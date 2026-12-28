import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createOpenapiClient,
  type OpenapiClientOptions,
  type RetryFetchOptions
} from '../src/index.js';
import type { paths } from '../fixtures/mini-api.paths.js';

const retry: RetryFetchOptions = {
  maxAttempts: 3,
  baseDelayMs: 10,
  jitter: false
};

const unavailable = (): Promise<Response> =>
  Promise.resolve(new Response('{"message":"busy"}', { status: 503 }));

const found = (): Promise<Response> =>
  Promise.resolve(new Response('{"id":"alice","name":"Alice"}'));

const offline = (): Promise<Response> =>
  Promise.reject(new TypeError('offline'));

const clientWith = (
  fetchImpl: typeof fetch,
  options: Partial<OpenapiClientOptions<paths>> = {}
) => {
  const created = createOpenapiClient<paths>({
    endpoint: 'https://api.example.test',
    fetchImpl,
    policies: { 'GET /users/{userId}': { retry } },
    ...options
  });
  if (!created.ok) throw new Error(created.error.kind);
  return created.value;
};

const getUser = (client: ReturnType<typeof clientWith>) =>
  client.GET('/users/{userId}', { params: { userId: 'alice' } });

const getIssue = (client: ReturnType<typeof clientWith>) =>
  client.GET('/repos/{owner}/{repo}/issues/{issue_number}', {
    params: { owner: 'octo', repo: 'demo', issue_number: 1 }
  });

describe('createOpenapiClient operation retry policy', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries the configured operation until it succeeds', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(unavailable)
      .mockImplementationOnce(found);

    const pending = getUser(clientWith(fetchImpl));
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toEqual({
      ok: true,
      value: { id: 'alice', name: 'Alice' }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('returns unexpected_status with operation metadata when attempts run out', async () => {
    const fetchImpl = vi.fn<typeof fetch>(unavailable);

    const pending = getUser(clientWith(fetchImpl));
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: {
        kind: 'unexpected_status',
        operationKey: 'GET /users/{userId}',
        template: '/users/{userId}',
        statusCode: 503
      }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('does not retry another operation on the same client', async () => {
    const fetchImpl = vi.fn<typeof fetch>(unavailable);

    const pending = getIssue(clientWith(fetchImpl));
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { kind: 'unexpected_status', statusCode: 503 }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('bounds attempts and backoff by the operation timeoutMs', async () => {
    const fetchImpl = vi.fn<typeof fetch>(unavailable);
    const client = clientWith(fetchImpl, {
      policies: {
        'GET /users/{userId}': {
          timeoutMs: 50,
          retry: { maxAttempts: 5, baseDelayMs: 1_000, jitter: false }
        }
      }
    });

    const pending = getUser(client);
    await vi.advanceTimersByTimeAsync(50);

    await expect(pending).resolves.toEqual({
      ok: false,
      error: { kind: 'timeout', timeoutMs: 50 }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts one breaker failure per exhausted call, shared across operations', async () => {
    const fetchImpl = vi.fn<typeof fetch>(offline);
    const client = clientWith(fetchImpl, {
      circuitBreaker: { failureThreshold: 2, cooldownMs: 60_000 }
    });

    const first = getUser(client);
    await vi.runAllTimersAsync();
    await expect(first).resolves.toMatchObject({
      error: { kind: 'fetch_failed' }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    // Reaching fetch proves the three attempts above counted as one failure.
    await expect(getIssue(client)).resolves.toMatchObject({
      error: { kind: 'fetch_failed' }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);

    await expect(getIssue(client)).resolves.toMatchObject({
      error: { kind: 'circuit_open' }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});
