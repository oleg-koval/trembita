import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRetryingFetch } from '../src/retryingFetch.js';

describe('createRetryingFetch', () => {
  it('returns first successful response without delay', async () => {
    const base = vi.fn(() =>
      Promise.resolve(new Response('', { status: 200 }))
    );
    const fetchImpl = createRetryingFetch(base, {
      maxAttempts: 3,
      baseDelayMs: 10,
      jitter: false
    });
    const res = await fetchImpl('https://example.test/x');
    expect(res.status).toBe(200);
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('retries on retryable status even without a response body', async () => {
    const base = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const fetchImpl = createRetryingFetch(base, {
      maxAttempts: 3,
      baseDelayMs: 0,
      retryOnFetchError: false,
      jitter: false
    });
    const res = await fetchImpl('https://example.test/x');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('cancels discarded bodies and leaves the last response readable', async () => {
    const cancel = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('cancel failed'))
      .mockReturnValueOnce(new Promise(() => undefined));
    const busy = () =>
      new Response(new ReadableStream({ cancel }), { status: 503 });
    const base = vi
      .fn()
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(new Response('still busy', { status: 503 }));
    const fetchImpl = createRetryingFetch(base, {
      maxAttempts: 3,
      baseDelayMs: 0,
      retryOnFetchError: false
    });
    const res = await fetchImpl('https://example.test/x');
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('still busy');
    expect(base).toHaveBeenCalledTimes(3);
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('retries on thrown fetch when enabled', async () => {
    const base = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(new Response('', { status: 200 }));
    const fetchImpl = createRetryingFetch(base, {
      maxAttempts: 3,
      baseDelayMs: 0,
      jitter: false
    });
    const res = await fetchImpl('https://example.test/x');
    expect(res.status).toBe(200);
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('throws last error when fetch keeps failing', async () => {
    const err = new Error('down');
    const base = vi.fn(() => Promise.reject(err));
    const fetchImpl = createRetryingFetch(base, {
      maxAttempts: 2,
      baseDelayMs: 0,
      jitter: false,
      retryOnFetchError: true
    });
    await expect(fetchImpl('https://example.test/x')).rejects.toThrow('down');
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('does not retry fetch errors when retryOnFetchError is false', async () => {
    const base = vi.fn(() => Promise.reject(new Error('nope')));
    const fetchImpl = createRetryingFetch(base, {
      maxAttempts: 3,
      baseDelayMs: 0,
      jitter: false,
      retryOnFetchError: false
    });
    await expect(fetchImpl('https://example.test/x')).rejects.toThrow('nope');
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('uses explicit maxDelayMs when option is finite', async () => {
    const base = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));
    const fetchImpl = createRetryingFetch(base, {
      maxAttempts: 2,
      baseDelayMs: 0,
      maxDelayMs: 500,
      jitter: false
    });
    const res = await fetchImpl('https://example.test/x');
    expect(res.status).toBe(200);
  });

  it('uses default maxDelay when maxDelayMs is not finite', async () => {
    const base = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));
    const fetchImpl = createRetryingFetch(base, {
      maxAttempts: 2,
      baseDelayMs: 0,
      maxDelayMs: Number.NaN,
      jitter: false
    });
    const res = await fetchImpl('https://example.test/x');
    expect(res.status).toBe(200);
  });

  it('applies jitter when enabled', async () => {
    const rand = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const base = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));
    const fetchImpl = createRetryingFetch(base, {
      maxAttempts: 2,
      baseDelayMs: 100,
      jitter: true
    });
    const res = await fetchImpl('https://example.test/x');
    expect(res.status).toBe(200);
    rand.mockRestore();
  });

  it('honors custom empty retry status list (no status retries)', async () => {
    const base = vi.fn(() =>
      Promise.resolve(new Response('', { status: 503 }))
    );
    const fetchImpl = createRetryingFetch(base, {
      maxAttempts: 3,
      baseDelayMs: 0,
      jitter: false,
      retryStatusCodes: []
    });
    const res = await fetchImpl('https://example.test/x');
    expect(res.status).toBe(503);
    expect(base).toHaveBeenCalledTimes(1);
  });
});

describe('createRetryingFetch with options that are not usable numbers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('makes one attempt when maxAttempts is NaN', async () => {
    const down = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('down'))
      .mockResolvedValue(new Response(''));
    const failing = createRetryingFetch(down, {
      maxAttempts: Number.NaN,
      baseDelayMs: 0
    });
    const rejected = expect(failing('https://example.test/x')).rejects.toThrow(
      'down'
    );
    await vi.runAllTimersAsync();
    await rejected;
    expect(down).toHaveBeenCalledTimes(1);

    const busy = vi.fn(() =>
      Promise.resolve(new Response('', { status: 503 }))
    );
    const unavailable = createRetryingFetch(busy, {
      maxAttempts: Number.NaN,
      baseDelayMs: 0
    });
    expect((await unavailable('https://example.test/x')).status).toBe(503);
    expect(busy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['NaN base delay', { baseDelayMs: Number.NaN }, 1_000],
    [
      'infinite base delay',
      { baseDelayMs: Infinity, maxDelayMs: 5_000 },
      1_000
    ],
    [
      'delay longer than a timer can hold',
      { baseDelayMs: 2 ** 40, maxDelayMs: 2 ** 40 },
      2 ** 31 - 1
    ]
  ])('waits before the next attempt with a %s', async (_name, delays, wait) => {
    const base = vi.fn(() =>
      Promise.resolve(new Response('', { status: 503 }))
    );
    const pending = createRetryingFetch(base, {
      maxAttempts: 2,
      jitter: false,
      ...delays
    })('https://example.test/x');
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(base).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(base).toHaveBeenCalledTimes(2);
    await pending;
  });

  it('keeps retrying with Infinity until the signal is aborted', async () => {
    const base = vi.fn(() => Promise.reject(new TypeError('down')));
    const controller = new AbortController();
    const rejected = expect(
      createRetryingFetch(base, {
        maxAttempts: Infinity,
        baseDelayMs: 100,
        maxDelayMs: 100,
        jitter: false
      })('https://example.test/x', { signal: controller.signal })
    ).rejects.toThrow('stop');
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort(new Error('stop'));
    await rejected;
    expect(base).toHaveBeenCalledTimes(11);
  });
});

describe('createRetryingFetch abort handling', () => {
  const url = 'https://example.test/x';
  const slowBackoff = { maxAttempts: 3, baseDelayMs: 1000, jitter: false };
  const unavailable = (): Promise<Response> =>
    Promise.resolve(new Response('', { status: 503 }));

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects with the signal reason when aborted during status backoff', async () => {
    let timersAtCancel: number | undefined;
    const body = new ReadableStream({
      cancel() {
        timersAtCancel = vi.getTimerCount();
      }
    });
    const discarded = new Response(body, { status: 503 });
    const base = vi.fn(() => Promise.resolve(discarded));
    const controller = new AbortController();
    const reason = new Error('stop');
    const pending = createRetryingFetch(base, slowBackoff)(url, {
      signal: controller.signal
    });
    const settled = expect(pending).rejects.toBe(reason);
    await vi.advanceTimersByTimeAsync(10);
    const timersDuringBackoff = vi.getTimerCount();
    controller.abort(reason);
    await settled;
    expect(timersAtCancel).toBe(0);
    expect(timersDuringBackoff).toBe(1);
    expect(base).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects with the signal reason when aborted during error backoff', async () => {
    const base = vi.fn(() => Promise.reject(new Error('network')));
    const controller = new AbortController();
    const reason = new Error('stop');
    const pending = createRetryingFetch(base, slowBackoff)(url, {
      signal: controller.signal
    });
    const settled = expect(pending).rejects.toBe(reason);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort(reason);
    await settled;
    expect(base).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('throws the original cause and stops when aborted during an attempt', async () => {
    const controller = new AbortController();
    const cause = new Error('in flight');
    const base = vi.fn(() => {
      controller.abort();
      return Promise.reject(cause);
    });
    await expect(
      createRetryingFetch(base, slowBackoff)(url, { signal: controller.signal })
    ).rejects.toBe(cause);
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('does not schedule a retry for a pre-aborted signal', async () => {
    const reason = new Error('already');
    const base = vi.fn(unavailable);
    await expect(
      createRetryingFetch(base, slowBackoff)(url, {
        signal: AbortSignal.abort(reason)
      })
    ).rejects.toBe(reason);
    expect(base).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honours the signal of a Request input', async () => {
    const base = vi.fn(unavailable);
    const controller = new AbortController();
    const request = new Request(url, { signal: controller.signal });
    const pending = createRetryingFetch(base, slowBackoff)(request);
    const settled = expect(pending).rejects.toMatchObject({
      name: 'AbortError'
    });
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await settled;
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('ignores the Request signal when init.signal is null', async () => {
    const base = vi.fn(unavailable);
    const request = new Request(url, { signal: AbortSignal.abort() });
    const pending = createRetryingFetch(base, slowBackoff)(request, {
      signal: null
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect((await pending).status).toBe(503);
    expect(base).toHaveBeenCalledTimes(3);
  });

  it('removes the abort listener after each completed backoff', async () => {
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const pending = createRetryingFetch(vi.fn(unavailable), slowBackoff)(url, {
      signal: controller.signal
    });
    await vi.advanceTimersByTimeAsync(3000);
    await pending;
    expect(add).toHaveBeenCalledTimes(2);
    expect(remove.mock.calls.map(([, listener]) => listener)).toEqual(
      add.mock.calls.map(([, listener]) => listener)
    );
  });
});
