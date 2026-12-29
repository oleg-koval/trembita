// setTimeout fires immediately for anything longer.
const MAX_TIMER_MS = 2 ** 31 - 1;
const FALLBACK_BASE_DELAY_MS = 1_000;

const DEFAULT_RETRY_STATUS = Object.freeze([429, 502, 503, 504] as const);

// `throwIfAborted` rejects with the signal's own reason, which need not be an Error.
const sleep = async (ms: number, signal: AbortSignal | null): Promise<void> => {
  signal?.throwIfAborted();
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(handle);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const handle = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });
  signal?.throwIfAborted();
};

// Mirrors fetch: `init.signal` (even `null`) overrides the Request's own signal.
const resolveSignal = (
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined
): AbortSignal | null => {
  if (init?.signal !== undefined) {
    return init.signal;
  }
  return input instanceof Request ? input.signal : null;
};

const computeBackoffMs = (
  attemptIndex: number,
  baseDelayMs: number,
  maxDelayMs: number,
  jitter: boolean
): number => {
  const exp = baseDelayMs * 2 ** attemptIndex;
  const capped = Math.min(MAX_TIMER_MS, maxDelayMs, exp);
  if (!jitter) {
    return capped;
  }
  return Math.floor(capped * (0.5 + Math.random() * 0.5));
};

export type RetryFetchOptions = Readonly<{
  /**
   * Total attempts including the first try (>= 1). `NaN` means one attempt.
   * `Infinity` retries until success, so pair it with a timeout or a signal.
   */
  maxAttempts: number;
  /**
   * Base delay before the second attempt (ms). Doubles each retry, capped by
   * maxDelayMs. A value that is not finite means 1_000.
   */
  baseDelayMs: number;
  /** Upper bound for backoff delay (ms). Defaults to 30_000. */
  maxDelayMs?: number;
  /** Add jitter to delay (default true). */
  jitter?: boolean;
  /** Retry when response status matches (default 429, 502, 503, 504). */
  retryStatusCodes?: readonly number[];
  /** Retry when `fetch` throws (default true). */
  retryOnFetchError?: boolean;
}>;

const shouldRetryStatus = (status: number, codes: readonly number[]): boolean =>
  codes.includes(status);

const cancelResponseBody = async (response: Response): Promise<void> => {
  try {
    await response.body?.cancel();
  } catch {
    // Best-effort cleanup of a discarded response; ignore cancel errors.
  }
};

/**
 * Wrap `fetch` with bounded retries + exponential backoff (with optional jitter).
 *
 * Aborting the request signal ends a pending backoff and stops further attempts.
 *
 * Safe for **GET** and other idempotent calls. Retrying **POST** may duplicate
 * side effects — gate with {@link RetryFetchOptions} (`retryStatusCodes`,
 * `retryOnFetchError`).
 */
export const createRetryingFetch = (
  baseFetch: typeof fetch,
  options: RetryFetchOptions
): typeof fetch => {
  // `attempt >= NaN` is never true, so NaN would retry without end.
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts) || 1);
  const baseDelayMs = Number.isFinite(options.baseDelayMs)
    ? Math.max(0, options.baseDelayMs)
    : FALLBACK_BASE_DELAY_MS;
  const maxDelayMs =
    options.maxDelayMs !== undefined && Number.isFinite(options.maxDelayMs)
      ? Math.max(baseDelayMs, options.maxDelayMs)
      : 30_000;
  const jitter = options.jitter !== false;
  const statusCodes = options.retryStatusCodes ?? [...DEFAULT_RETRY_STATUS];
  const retryOnFetchError = options.retryOnFetchError !== false;

  return async (input, init) => {
    const signal = resolveSignal(input, init);
    let attempt = 0;
    for (;;) {
      try {
        const response = await baseFetch(input, init);
        const retryable =
          attempt < maxAttempts - 1 &&
          shouldRetryStatus(response.status, statusCodes);
        if (retryable) {
          await cancelResponseBody(response);
          const delayMs = computeBackoffMs(
            attempt,
            baseDelayMs,
            maxDelayMs,
            jitter
          );
          await sleep(delayMs, signal);
          attempt += 1;
          continue;
        }
        return response;
      } catch (cause) {
        if (
          signal?.aborted ||
          !retryOnFetchError ||
          attempt >= maxAttempts - 1
        ) {
          throw cause;
        }
        const delayMs = computeBackoffMs(
          attempt,
          baseDelayMs,
          maxDelayMs,
          jitter
        );
        await sleep(delayMs, signal);
        attempt += 1;
      }
    }
  };
};
