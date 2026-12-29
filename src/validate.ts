import { err, ok, type Result } from './result.js';
import type { TrembitaInitError } from './errors.js';
import { validateHttpEndpoint } from './url.js';

export type Logger = Readonly<
  Partial<{
    trace: (...args: readonly unknown[]) => void;
    debug: (...args: readonly unknown[]) => void;
    info: (...args: readonly unknown[]) => void;
    warn: (...args: readonly unknown[]) => void;
    error: (...args: readonly unknown[]) => void;
  }>
>;

export type CircuitBreakerOptions = Readonly<{
  failureThreshold: number;
  cooldownMs: number;
}>;

/** `fetch` settings passed through unchanged. An invalid value makes `fetch` fail. */
export type FetchSettings = Readonly<{
  redirect?: 'follow' | 'error' | 'manual';
  credentials?: 'omit' | 'same-origin' | 'include';
  cache?:
    | 'default'
    | 'no-store'
    | 'reload'
    | 'no-cache'
    | 'force-cache'
    | 'only-if-cached';
  keepalive?: boolean;
}>;

const FETCH_SETTINGS = [
  'redirect',
  'credentials',
  'cache',
  'keepalive'
] as const;

export const pickFetchSettings = (options: FetchSettings): FetchSettings =>
  Object.fromEntries(
    FETCH_SETTINGS.flatMap((key) =>
      options[key] === undefined ? [] : [[key, options[key]]]
    )
  );

export type TrembitaInitOptions = Readonly<{
  endpoint: string;
  log?: Logger;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  circuitBreaker?: CircuitBreakerOptions;
  /** Largest response body to accept, in bytes after decompression. */
  maxResponseBytes?: number;
}> &
  FetchSettings;

// Rejected instead of ignored: a limit that silently does nothing is unsafe.
export const isByteLimit = (value: unknown): value is number | undefined =>
  value === undefined || (Number.isSafeInteger(value) && Number(value) >= 0);

export const isOptionsObject = (value: unknown): boolean => {
  if (value === null) {
    return false;
  }
  const t = typeof value;
  return t === 'object' || t === 'function';
};

export const validateInitOptions = (
  options: unknown
): Result<TrembitaInitOptions, TrembitaInitError> => {
  if (options === undefined || options === null) {
    return err({ kind: 'missing_options' });
  }
  if (!isOptionsObject(options)) {
    return err({ kind: 'options_not_object' });
  }
  const o = options as Record<string, unknown>;
  if (!('endpoint' in o) || o.endpoint === undefined || o.endpoint === null) {
    return err({ kind: 'missing_endpoint' });
  }
  if (typeof o.endpoint !== 'string') {
    return err({ kind: 'endpoint_not_string' });
  }
  const endpointResult = validateHttpEndpoint(o.endpoint);
  if (!endpointResult.ok) {
    return endpointResult;
  }
  const { maxResponseBytes } = o;
  if (!isByteLimit(maxResponseBytes)) {
    return err({ kind: 'invalid_max_response_bytes' });
  }

  const timeoutMs =
    typeof o.timeoutMs === 'number' &&
    Number.isFinite(o.timeoutMs) &&
    o.timeoutMs > 0
      ? o.timeoutMs
      : undefined;

  const circuitBreaker =
    typeof o.circuitBreaker === 'object' && o.circuitBreaker !== null
      ? (o.circuitBreaker as Record<string, unknown>)
      : undefined;
  const failureThreshold =
    typeof circuitBreaker?.failureThreshold === 'number' &&
    Number.isFinite(circuitBreaker.failureThreshold) &&
    circuitBreaker.failureThreshold > 0
      ? Math.floor(circuitBreaker.failureThreshold)
      : undefined;
  const cooldownMs =
    typeof circuitBreaker?.cooldownMs === 'number' &&
    Number.isFinite(circuitBreaker.cooldownMs) &&
    circuitBreaker.cooldownMs > 0
      ? circuitBreaker.cooldownMs
      : undefined;

  return ok({
    endpoint: endpointResult.value,
    ...pickFetchSettings(o),
    ...(typeof o.log === 'object' && o.log !== null ? { log: o.log } : {}),
    ...(typeof o.fetchImpl === 'function'
      ? { fetchImpl: o.fetchImpl as typeof fetch }
      : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
    ...(failureThreshold !== undefined && cooldownMs !== undefined
      ? {
          circuitBreaker: {
            failureThreshold,
            cooldownMs
          }
        }
      : {})
  });
};
