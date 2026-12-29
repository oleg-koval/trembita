import { DEFAULT_EXPECTED_CODES } from './constants.js';
import type {
  TrembitaInitError,
  TrembitaRequestError,
  TrembitaSendError
} from './errors.js';
import { err, ok, type Result } from './result.js';
import {
  createRetryingFetch,
  type RetryFetchOptions
} from './retryingFetch.js';
import { appendQuery, joinEndpointPath } from './url.js';
import type {
  CircuitBreakerOptions,
  FetchSettings,
  Logger
} from './validate.js';
import {
  isByteLimit,
  pickFetchSettings,
  validateInitOptions
} from './validate.js';

export type TrembitaHttpResponse = Readonly<{
  statusCode: number;
  body: unknown;
  /** Resolved request path (from `path` or `url`). */
  path: string;
}>;

export type TrembitaFetchOptions = Readonly<{
  path?: string;
  url?: string;
  method?: string;
  headers?: Readonly<Record<string, string>>;
  query?: Readonly<
    Record<string, string | number | boolean | null | undefined>
  >;
  qs?: Readonly<Record<string, string | number | boolean | null | undefined>>;
  body?: unknown;
  expectedCodes?: readonly number[];
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Retry this call only; `timeoutMs` covers all attempts and backoff. */
  retry?: RetryFetchOptions;
  /** Largest response body to accept, in bytes after decompression. */
  maxResponseBytes?: number;
}> &
  FetchSettings;

export type TrembitaClient = Readonly<{
  endpoint: string;
  log: Logger;
  client: (
    options: TrembitaFetchOptions
  ) => Promise<Result<TrembitaHttpResponse, TrembitaSendError>>;
  request: (
    options: TrembitaFetchOptions
  ) => Promise<Result<unknown, TrembitaRequestError>>;
}>;

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'proxy-authorization'
]);

const REDACTED_HEADER_VALUE = '[REDACTED]';

const sanitizeHeaders = (
  headers: HeadersInit | undefined
): Readonly<Record<string, string>> => {
  const sanitized: Record<string, string> = {};
  const normalizedHeaders = new Headers(headers);
  normalizedHeaders.forEach((value, key) => {
    sanitized[key] = SENSITIVE_HEADER_NAMES.has(key)
      ? REDACTED_HEADER_VALUE
      : value;
  });
  return sanitized;
};

const callLog = (
  logger: Logger,
  level: keyof Logger,
  event: string,
  details: Readonly<Record<string, unknown>>
): void => {
  const fn = logger[level];
  if (typeof fn !== 'function') {
    return;
  }
  try {
    fn(event, details);
  } catch {
    /* user logger must not break Result/no-throw contract */
  }
};

const resolvePath = (
  options: TrembitaFetchOptions
): Result<string, TrembitaSendError> => {
  const raw = options.url ?? options.path;
  if (raw === undefined) {
    return err({ kind: 'invalid_request_options', reason: 'missing_path' });
  }
  if (typeof raw !== 'string') {
    return err({ kind: 'invalid_request_options', reason: 'path_not_string' });
  }
  return ok(raw);
};

const resolveQuery = (
  options: TrembitaFetchOptions
):
  | Readonly<Record<string, string | number | boolean | null | undefined>>
  | undefined => options.qs ?? options.query;

const serializeBody = (
  body: unknown
): Result<string | undefined, TrembitaSendError> => {
  if (body === undefined || typeof body === 'string') {
    return ok(body);
  }
  try {
    // A function or symbol gives undefined, which would send an empty body.
    const text = JSON.stringify(body) as string | undefined;
    if (text !== undefined) {
      return ok(text);
    }
  } catch {
    /* circular value, BigInt, or a toJSON that throws */
  }
  return err({
    kind: 'invalid_request_options',
    reason: 'unserializable_body'
  });
};

const buildRequestInit = (
  options: TrembitaFetchOptions,
  body: string | undefined
): RequestInit => {
  const method =
    options.method ?? (options.body !== undefined ? 'POST' : 'GET');
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return { method, headers, body };
};

type BuiltSignal = Readonly<{
  signal: AbortSignal | undefined;
  didTimeout: () => boolean;
  cleanup: () => void;
}>;

const buildSignal = (
  options: TrembitaFetchOptions,
  defaultTimeoutMs: number | undefined
): BuiltSignal => {
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const onAbort = (): void => {
    controller.abort();
  };
  options.signal?.addEventListener('abort', onAbort);
  if (options.signal?.aborted) {
    controller.abort();
  }

  if (timeoutMs !== undefined) {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const signal =
    options.signal === undefined && timeoutMs === undefined
      ? undefined
      : controller.signal;

  return {
    signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      options.signal?.removeEventListener('abort', onAbort);
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  };
};

type CircuitBreakerState = {
  readonly options: CircuitBreakerOptions;
  failures: number;
  openedUntilMs: number | undefined;
};

const isCircuitOpen = (state: CircuitBreakerState): number | undefined => {
  if (state.openedUntilMs === undefined) {
    return undefined;
  }
  const remaining = state.openedUntilMs - Date.now();
  if (remaining <= 0) {
    state.openedUntilMs = undefined;
    state.failures = 0;
    return undefined;
  }
  return remaining;
};

const registerFailure = (state: CircuitBreakerState): void => {
  state.failures += 1;
  if (state.failures >= state.options.failureThreshold) {
    state.openedUntilMs = Date.now() + state.options.cooldownMs;
  }
};

const registerSuccess = (state: CircuitBreakerState): void => {
  state.failures = 0;
  state.openedUntilMs = undefined;
};

/** Stops reading as soon as the limit is passed. */
const readBody = async (
  response: Response,
  maxResponseBytes: number | undefined
): Promise<Result<string, TrembitaSendError>> => {
  if (maxResponseBytes === undefined || response.body === null) {
    return ok(await response.text());
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return ok(text + decoder.decode());
    }
    received += value.byteLength;
    if (received > maxResponseBytes) {
      // Not awaited: a stream that is slow to cancel must not delay the result.
      reader.cancel().catch(() => undefined);
      return err({
        kind: 'response_too_large',
        maxResponseBytes,
        statusCode: response.status
      });
    }
    text += decoder.decode(value, { stream: true });
  }
};

const parseResponseBody = (
  text: string,
  contentType: string | null,
  allowTextFallback: boolean
): Result<{ body: unknown; textFallback: boolean }, TrembitaSendError> => {
  if (text.length === 0) {
    return ok({ body: undefined, textFallback: false });
  }
  try {
    return ok({ body: JSON.parse(text) as unknown, textFallback: false });
  } catch (cause) {
    const mediaType = contentType?.split(';', 1)[0]?.trim().toLowerCase();
    const isTextualMediaType =
      mediaType?.startsWith('text/') === true ||
      mediaType === 'application/xml' ||
      mediaType === 'application/xhtml+xml' ||
      mediaType?.endsWith('+xml') === true;
    if (allowTextFallback && isTextualMediaType) {
      return ok({ body: text, textFallback: true });
    }
    return err({ kind: 'invalid_json', cause });
  }
};

const makeSend =
  (
    endpoint: string,
    fetchImpl: typeof fetch,
    log: Logger,
    defaultTimeoutMs: number | undefined,
    circuitBreaker: CircuitBreakerState | undefined,
    defaultSettings: FetchSettings,
    defaultMaxResponseBytes: number | undefined
  ) =>
  async (
    options: TrembitaFetchOptions
  ): Promise<Result<TrembitaHttpResponse, TrembitaSendError>> => {
    const pathResult = resolvePath(options);
    if (!pathResult.ok) {
      return pathResult;
    }
    if (!isByteLimit(options.maxResponseBytes)) {
      return err({
        kind: 'invalid_request_options',
        reason: 'invalid_max_response_bytes'
      });
    }
    const requestBody = serializeBody(options.body);
    if (!requestBody.ok) {
      return requestBody;
    }
    if (circuitBreaker !== undefined) {
      const retryAfterMs = isCircuitOpen(circuitBreaker);
      if (retryAfterMs !== undefined) {
        callLog(log, 'warn', 'request:circuit_open', {
          endpoint,
          path: pathResult.value,
          retryAfterMs
        });
        return err({ kind: 'circuit_open', retryAfterMs });
      }
    }

    let fullUrl = joinEndpointPath(endpoint, pathResult.value);
    const query = resolveQuery(options);
    if (query) {
      fullUrl = appendQuery(fullUrl, query);
    }

    const init: RequestInit = {
      ...defaultSettings,
      ...pickFetchSettings(options),
      ...buildRequestInit(options, requestBody.value)
    };
    const { signal, didTimeout, cleanup } = buildSignal(
      options,
      defaultTimeoutMs
    );
    if (signal !== undefined) {
      init.signal = signal;
    }

    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const startedAtMs = Date.now();
    callLog(log, 'debug', 'request:start', {
      endpoint,
      path: pathResult.value,
      method: init.method,
      headers: sanitizeHeaders(init.headers)
    });
    try {
      // Wrapped inside the call so the circuit breaker only sees the last attempt.
      const send =
        options.retry === undefined
          ? fetchImpl
          : createRetryingFetch(fetchImpl, options.retry);
      const response = await send(fullUrl, init);
      const maxResponseBytes =
        options.maxResponseBytes ?? defaultMaxResponseBytes;
      const textResult = await readBody(response, maxResponseBytes);
      if (!textResult.ok) {
        if (circuitBreaker !== undefined) {
          registerFailure(circuitBreaker);
        }
        callLog(log, 'error', 'request:response_too_large', {
          endpoint,
          path: pathResult.value,
          statusCode: response.status,
          durationMs: Date.now() - startedAtMs,
          maxResponseBytes,
          errorKind: textResult.error.kind
        });
        return textResult;
      }
      const bodyResult = parseResponseBody(
        textResult.value,
        response.headers.get('content-type'),
        !(options.expectedCodes ?? DEFAULT_EXPECTED_CODES).includes(
          response.status
        )
      );
      if (!bodyResult.ok) {
        if (circuitBreaker !== undefined) {
          registerFailure(circuitBreaker);
        }
        callLog(log, 'error', 'request:invalid_json', {
          endpoint,
          path: pathResult.value,
          statusCode: response.status,
          durationMs: Date.now() - startedAtMs,
          errorKind: bodyResult.error.kind
        });
        return bodyResult;
      }

      if (circuitBreaker !== undefined) {
        if (bodyResult.value.textFallback) {
          registerFailure(circuitBreaker);
        } else {
          registerSuccess(circuitBreaker);
        }
      }
      callLog(log, 'info', 'request:success', {
        endpoint,
        path: pathResult.value,
        statusCode: response.status,
        durationMs: Date.now() - startedAtMs
      });
      return ok({
        statusCode: response.status,
        body: bodyResult.value.body,
        path: pathResult.value
      });
    } catch (cause) {
      if (timeoutMs !== undefined && didTimeout()) {
        if (circuitBreaker !== undefined) {
          registerFailure(circuitBreaker);
        }
        callLog(log, 'error', 'request:timeout', {
          endpoint,
          path: pathResult.value,
          durationMs: Date.now() - startedAtMs,
          timeoutMs
        });
        return err({ kind: 'timeout', timeoutMs });
      }
      if (circuitBreaker !== undefined) {
        registerFailure(circuitBreaker);
      }
      callLog(log, 'error', 'request:fetch_failed', {
        endpoint,
        path: pathResult.value,
        durationMs: Date.now() - startedAtMs,
        errorKind: 'fetch_failed'
      });
      return err({ kind: 'fetch_failed', cause });
    } finally {
      cleanup();
    }
  };

const makeRequest =
  (endpoint: string, send: ReturnType<typeof makeSend>, log: Logger) =>
  async (
    options: TrembitaFetchOptions
  ): Promise<Result<unknown, TrembitaRequestError>> => {
    const sent = await send(options);
    if (!sent.ok) {
      return sent;
    }
    const expectedCodes = options.expectedCodes ?? DEFAULT_EXPECTED_CODES;
    const { statusCode, body, path } = sent.value;
    if (!expectedCodes.includes(statusCode)) {
      callLog(log, 'warn', 'request:unexpected_status', {
        endpoint,
        path,
        statusCode,
        expectedCodes
      });
      return err({
        kind: 'unexpected_status',
        statusCode,
        body,
        request: { endpoint, path, expectedCodes }
      });
    }
    return ok(body);
  };

export const createTrembita = (
  options: unknown
): Result<TrembitaClient, TrembitaInitError> => {
  const validated = validateInitOptions(options);
  if (!validated.ok) {
    return validated;
  }

  const {
    endpoint,
    fetchImpl = globalThis.fetch,
    log = {},
    timeoutMs,
    circuitBreaker,
    maxResponseBytes
  } = validated.value;

  const circuitState =
    circuitBreaker === undefined
      ? undefined
      : {
          options: circuitBreaker,
          failures: 0,
          openedUntilMs: undefined
        };

  const send = makeSend(
    endpoint,
    fetchImpl,
    log,
    timeoutMs,
    circuitState,
    pickFetchSettings(validated.value),
    maxResponseBytes
  );
  const request = makeRequest(endpoint, send, log);
  return ok({
    endpoint,
    log,
    client: send,
    request
  });
};
