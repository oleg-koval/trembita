import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HTTP_OK,
  createRetryingFetch,
  createTrembita,
  isOptionsObject
} from '../src/index.js';
import type { TrembitaFetchOptions } from '../src/trembita.js';

const dirname = fileURLToPath(new URL('.', import.meta.url));

const expectedBody = JSON.parse(
  readFileSync(`${dirname}/responses/get-users-page-2.json`, 'utf8')
) as unknown;

const noopLogger = {
  trace: (): void => undefined,
  debug: (): void => undefined,
  info: (): void => undefined,
  warn: (): void => undefined,
  error: (): void => undefined
};

function getFetchMockArgs(
  fetchImpl: { mock: { calls: unknown[][] } },
  callIndex = 0
): [RequestInfo | URL, RequestInit | undefined] {
  const row = fetchImpl.mock.calls[callIndex];
  expect(row).toBeDefined();
  return row as [RequestInfo | URL, RequestInit | undefined];
}

function fetchInputToString(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

describe('isOptionsObject', () => {
  it('returns false for null', () => {
    expect(isOptionsObject(null)).toBe(false);
  });

  it('returns true for function', () => {
    expect(isOptionsObject((): number => 1)).toBe(true);
  });
});

describe('createTrembita', () => {
  const clientOptions = {
    endpoint: 'https://example.com/api',
    log: noopLogger
  };

  it('returns client with client, request, endpoint, log', () => {
    const created = createTrembita(clientOptions);
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    expect(created.value).toMatchObject({
      endpoint: clientOptions.endpoint
    });
    expect(created.value.client).toBeTypeOf('function');
    expect(created.value.request).toBeTypeOf('function');
    expect(created.value.log).toBe(noopLogger);
  });

  it('fails when options missing', () => {
    const created = createTrembita(undefined);
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(created.error).toEqual({ kind: 'missing_options' });
  });

  it('fails when options not object', () => {
    const created = createTrembita(1);
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(created.error).toEqual({ kind: 'options_not_object' });
  });

  it('fails when endpoint missing', () => {
    const created = createTrembita({});
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(created.error).toEqual({ kind: 'missing_endpoint' });
  });

  it('fails when endpoint not string', () => {
    const created = createTrembita({ endpoint: 1 });
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(created.error).toEqual({ kind: 'endpoint_not_string' });
  });

  it('fails when endpoint not valid url', () => {
    const created = createTrembita({ endpoint: '!url' });
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(created.error).toEqual({
      kind: 'endpoint_invalid_url',
      reason: 'parse'
    });
  });

  it('fails when endpoint uses unsupported protocol', () => {
    const created = createTrembita({ endpoint: 'ftp://example.com' });
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(created.error).toEqual({
      kind: 'endpoint_invalid_url',
      reason: 'protocol'
    });
  });

  it('fails when protocol missing', () => {
    const created = createTrembita({ endpoint: 'example.com' });
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(created.error).toEqual({
      kind: 'endpoint_invalid_url',
      reason: 'parse'
    });
  });

  it('fails when host missing', () => {
    const created = createTrembita({ endpoint: 'http://' });
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(created.error).toEqual({
      kind: 'endpoint_invalid_url',
      reason: 'parse'
    });
  });

  it('uses no-op logger as default log', () => {
    const created = createTrembita({ endpoint: 'https://example.com/api' });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    expect(created.value.log).toEqual({});
  });

  it('does not write to console when logger not provided', async () => {
    const spies = (
      ['log', 'trace', 'debug', 'info', 'warn', 'error'] as const
    ).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined)
    );
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(expectedBody), { status: HTTP_OK })
      )
      .mockResolvedValueOnce(new Response(undefined, { status: 404 }))
      .mockRejectedValueOnce(new Error('network'));
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    const success = await created.value.request({ path: '/users' });
    const unexpected = await created.value.request({ path: '/missing' });
    const failed = await created.value.request({ path: '/fail' });
    expect(success.ok).toBe(true);
    expect(unexpected).toMatchObject({
      error: { kind: 'unexpected_status' }
    });
    expect(failed).toMatchObject({ error: { kind: 'fetch_failed' } });
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it('emits lifecycle logs when logger provided', async () => {
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn()
    };
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(expectedBody), { status: HTTP_OK })
      )
    );
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl,
      log: logger
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({ path: '/users' });
    expect(res.ok).toBe(true);
    expect(logger.debug.mock.calls).toStrictEqual([
      [
        'request:start',
        {
          endpoint: 'https://example.com/api',
          path: '/users',
          method: 'GET',
          headers: {}
        }
      ]
    ]);
    expect(logger.info.mock.calls).toStrictEqual([
      [
        'request:success',
        {
          endpoint: 'https://example.com/api',
          path: '/users',
          statusCode: HTTP_OK,
          durationMs: expect.any(Number) as number
        }
      ]
    ]);
  });

  it('does not reject when request:start logger throws', async () => {
    const logger = {
      debug: vi.fn(() => {
        throw new Error('logger transport failed');
      }),
      info: vi.fn()
    };
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(expectedBody), { status: HTTP_OK })
      )
    );
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl,
      log: logger
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({ path: '/users' });
    expect(res.ok).toBe(true);
    expect(logger.debug).toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalled();
  });

  it('redacts sensitive headers in request:start logs', async () => {
    const logger = {
      debug: vi.fn()
    };
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(expectedBody), { status: HTTP_OK })
      )
    );
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl,
      log: logger
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({
      path: '/users',
      headers: {
        Authorization: 'Bearer super-secret',
        Cookie: 'session=abc',
        'Set-Cookie': 'session=def',
        'X-Api-Key': 'token',
        'Proxy-Authorization': 'Basic super-secret',
        'X-Request-Id': 'req-1'
      }
    });
    expect(res.ok).toBe(true);
    expect(logger.debug).toHaveBeenCalledWith(
      'request:start',
      expect.objectContaining({
        headers: {
          authorization: '[REDACTED]',
          cookie: '[REDACTED]',
          'set-cookie': '[REDACTED]',
          'x-api-key': '[REDACTED]',
          'proxy-authorization': '[REDACTED]',
          'x-request-id': 'req-1'
        }
      })
    );
  });

  it('emits warning on unexpected status', async () => {
    const logger = {
      info: vi.fn(),
      warn: vi.fn()
    };
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response(undefined, { status: 404 }))
    );
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl,
      log: logger
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({
      path: '/missing',
      expectedCodes: [HTTP_OK]
    });
    expect(res.ok).toBe(false);
    expect(logger.warn.mock.calls).toStrictEqual([
      [
        'request:unexpected_status',
        {
          endpoint: 'https://example.com/api',
          path: '/missing',
          statusCode: 404,
          expectedCodes: [HTTP_OK]
        }
      ]
    ]);
    expect(logger.info).toHaveBeenCalledWith(
      'request:success',
      expect.objectContaining({ statusCode: 404 })
    );
    expect(logger.info).toHaveBeenCalledBefore(logger.warn);
  });

  it('emits error on fetch failure', async () => {
    const logger = {
      error: vi.fn()
    };
    const fetchImpl = vi.fn(() => Promise.reject(new Error('network')));
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl,
      log: logger
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({ path: '/fail' });
    expect(res.ok).toBe(false);
    expect(logger.error.mock.calls).toStrictEqual([
      [
        'request:fetch_failed',
        {
          endpoint: 'https://example.com/api',
          path: '/fail',
          durationMs: expect.any(Number) as number,
          errorKind: 'fetch_failed'
        }
      ]
    ]);
  });

  it('emits error on invalid json', async () => {
    const logger = { error: vi.fn() };
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl: () => Promise.resolve(new Response('{', { status: HTTP_OK })),
      log: logger
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await created.value.request({ path: '/broken-json' });
    expect(logger.error.mock.calls).toStrictEqual([
      [
        'request:invalid_json',
        {
          endpoint: 'https://example.com/api',
          path: '/broken-json',
          statusCode: HTTP_OK,
          durationMs: expect.any(Number) as number,
          errorKind: 'invalid_json'
        }
      ]
    ]);
  });

  it('emits error on timeout', async () => {
    const logger = { error: vi.fn() };
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl: (_: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
      log: logger
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await created.value.request({ path: '/slow', timeoutMs: 10 });
    expect(logger.error.mock.calls).toStrictEqual([
      [
        'request:timeout',
        {
          endpoint: 'https://example.com/api',
          path: '/slow',
          durationMs: expect.any(Number) as number,
          timeoutMs: 10
        }
      ]
    ]);
  });

  it('emits only a warning when the circuit is open', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() };
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl: () => Promise.reject(new Error('network')),
      circuitBreaker: { failureThreshold: 1, cooldownMs: 60_000 },
      log: logger
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await created.value.request({ path: '/unstable' });
    await created.value.request({ path: '/unstable' });
    expect(logger.debug).toHaveBeenCalledOnce();
    expect(logger.warn.mock.calls).toStrictEqual([
      [
        'request:circuit_open',
        {
          endpoint: 'https://example.com/api',
          path: '/unstable',
          retryAfterMs: expect.any(Number) as number
        }
      ]
    ]);
  });

  it('never passes request or response bodies to the logger', async () => {
    const logger = {
      trace: vi.fn(),
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn()
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('{"token":"response-secret"}', { status: HTTP_OK })
      )
      .mockResolvedValueOnce(
        new Response('{"token":"response-secret"}', { status: 500 })
      )
      .mockResolvedValueOnce(
        new Response('response-secret', { status: HTTP_OK })
      );
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl,
      log: logger
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const options = { path: '/users', body: { password: 'request-secret' } };
    await created.value.request(options);
    await created.value.request(options);
    await created.value.request(options);
    expect(logger.error).toHaveBeenCalledWith(
      'request:invalid_json',
      expect.anything()
    );
    // inspect, not JSON.stringify: an Error's message would serialise as {}
    const logged = inspect(
      Object.values(logger).flatMap((method) => method.mock.calls),
      { depth: Infinity }
    );
    expect(logged).not.toContain('request-secret');
    expect(logged).not.toContain('response-secret');
  });

  it('client returns status and body', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(expectedBody), { status: HTTP_OK })
      )
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.client({
      url: '/users',
      qs: { page: 2 },
      expectedCodes: [HTTP_OK]
    });
    expect(res.ok).toBe(true);
    if (!res.ok) {
      return;
    }
    expect(res.value.statusCode).toBe(HTTP_OK);
    expect(res.value.body).toEqual(expectedBody);
    expect(res.value.path).toBe('/users');
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [calledUrl] = getFetchMockArgs(fetchImpl);
    expect(fetchInputToString(calledUrl)).toBe(
      'https://example.com/api/users?page=2'
    );
  });

  it('request returns body when expectedCodes match', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(expectedBody), { status: HTTP_OK })
      )
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({
      url: '/users',
      qs: { page: 2 },
      expectedCodes: [HTTP_OK]
    });
    expect(res.ok).toBe(true);
    if (!res.ok) {
      return;
    }
    expect(res.value).toEqual(expectedBody);
  });

  it('request defaults expectedCodes to 200 and 201', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(expectedBody), { status: HTTP_OK })
      )
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({
      url: '/users',
      qs: { page: 2 }
    });
    expect(res.ok).toBe(true);
    if (!res.ok) {
      return;
    }
    expect(res.value).toEqual(expectedBody);
  });

  it('request accepts NOT_FOUND when expected', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response(undefined, { status: 404 }))
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({
      url: '/profiles',
      expectedCodes: [404]
    });
    expect(res.ok).toBe(true);
    if (!res.ok) {
      return;
    }
    expect(res.value).toBeUndefined();
  });

  it('request returns unexpected_status when code not expected', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response(undefined, { status: 404 }))
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({
      url: '/profiles/1',
      expectedCodes: [HTTP_OK]
    });
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error).toEqual({
      kind: 'unexpected_status',
      statusCode: 404,
      body: undefined,
      request: {
        endpoint: clientOptions.endpoint,
        path: '/profiles/1',
        expectedCodes: [HTTP_OK]
      }
    });
  });

  it('request fails when path missing', async () => {
    const created = createTrembita(clientOptions);
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({});
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error).toEqual({
      kind: 'invalid_request_options',
      reason: 'missing_path'
    });
  });

  it('client fails when path missing', async () => {
    const created = createTrembita(clientOptions);
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.client({});
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error).toEqual({
      kind: 'invalid_request_options',
      reason: 'missing_path'
    });
  });

  it('client fails when path not string', async () => {
    const created = createTrembita(clientOptions);
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.client({
      path: 1
    } as unknown as TrembitaFetchOptions);
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error).toEqual({
      kind: 'invalid_request_options',
      reason: 'path_not_string'
    });
  });

  it('client fails on invalid json body', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response('{', {
          status: HTTP_OK,
          headers: { 'Content-Type': 'application/json' }
        })
      )
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.client({ path: '/x' });
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error.kind).toBe('invalid_json');
  });

  it.each([
    undefined,
    '',
    '   ',
    'application/json',
    'Application/Problem+JSON; charset=utf-8'
  ])('rejects malformed JSON with content type %j', async (contentType) => {
    const response = new Response('{', { status: HTTP_OK });
    if (contentType === undefined) {
      response.headers.delete('content-type');
    } else {
      response.headers.set('content-type', contentType);
    }
    const created = createTrembita({
      ...clientOptions,
      fetchImpl: () => Promise.resolve(response)
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    expect(await created.value.client({ path: '/malformed' })).toMatchObject({
      ok: false,
      error: { kind: 'invalid_json' }
    });
  });

  it('parses valid JSON despite an explicitly non-JSON content type', async () => {
    const created = createTrembita({
      ...clientOptions,
      fetchImpl: () =>
        Promise.resolve(
          new Response('{"ok":true}', {
            headers: { 'Content-Type': 'text/plain' }
          })
        )
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    expect(await created.value.request({ path: '/mislabelled' })).toEqual({
      ok: true,
      value: { ok: true }
    });
  });

  it('client fails on fetch throw', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new Error('network')));
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.client({ path: '/x' });
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error.kind).toBe('fetch_failed');
    if (res.error.kind !== 'fetch_failed') {
      return;
    }
    expect(res.error.cause).toBeInstanceOf(Error);
    expect((res.error.cause as Error).message).toBe('network');
  });

  it('supports query alias and path alias', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response('{}', { status: HTTP_OK }))
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.client({ path: 'ping', query: { a: 1 } });
    expect(res.ok).toBe(true);
    if (!res.ok) {
      return;
    }
    const [pingUrl] = getFetchMockArgs(fetchImpl);
    expect(fetchInputToString(pingUrl)).toBe(
      'https://example.com/api/ping?a=1'
    );
  });

  it('normalizes trailing slash on endpoint', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response('{}', { status: HTTP_OK }))
    );
    const created = createTrembita({
      endpoint: 'https://example.com/api/',
      log: noopLogger,
      fetchImpl
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    await created.value.client({ path: '/users' });
    const [usersUrl] = getFetchMockArgs(fetchImpl);
    expect(fetchInputToString(usersUrl)).toBe('https://example.com/api/users');
  });

  it('uses explicit method when body absent', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response('{}', { status: HTTP_OK }))
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    await created.value.client({ path: '/x', method: 'DELETE' });
    const [, deleteInit] = getFetchMockArgs(fetchImpl);
    expect(deleteInit?.method).toBe('DELETE');
  });

  it('POST json body sets content-type', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response('{}', { status: HTTP_OK }))
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    await created.value.client({ path: '/p', body: { a: 1 } });
    const [, postInit] = getFetchMockArgs(fetchImpl);
    expect(postInit?.method).toBe('POST');
    expect(postInit?.body).toBe(JSON.stringify({ a: 1 }));
    const headers = new Headers(postInit?.headers);
    expect(headers.get('content-type')).toBe('application/json');
  });

  it('request preserves text error bodies for unexpected statuses', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response('upstream unavailable', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        })
      )
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    const res = await created.value.request({
      path: '/unavailable',
      expectedCodes: [HTTP_OK]
    });

    expect(res).toMatchObject({
      ok: false,
      error: {
        kind: 'unexpected_status',
        statusCode: 503,
        body: 'upstream unavailable'
      }
    });
  });

  it('does not decode unexpected binary error bodies as text', async () => {
    const created = createTrembita({
      ...clientOptions,
      fetchImpl: () =>
        Promise.resolve(
          new Response(new Uint8Array([0xff, 0xfe, 0xfd]), {
            status: 503,
            headers: { 'Content-Type': 'application/octet-stream' }
          })
        )
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const result = await created.value.request({
      path: '/binary-error',
      expectedCodes: [HTTP_OK]
    });
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'invalid_json' }
    });
  });

  it('rejects malformed plain text on an expected status', async () => {
    const created = createTrembita({
      ...clientOptions,
      fetchImpl: () =>
        Promise.resolve(
          new Response('not json', {
            status: HTTP_OK,
            headers: { 'Content-Type': 'text/plain' }
          })
        )
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const result = await created.value.request({ path: '/malformed' });
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'invalid_json' }
    });
  });

  it('does not clear breaker failures for unexpected plain text', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('network failure'))
      .mockResolvedValueOnce(
        new Response('upstream unavailable', {
          status: 503,
          headers: { 'Content-Type': 'text/plain' }
        })
      )
      .mockRejectedValueOnce(new Error('network failure'));
    const created = createTrembita({
      ...clientOptions,
      fetchImpl,
      circuitBreaker: { failureThreshold: 2, cooldownMs: 60_000 }
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const first = await created.value.request({ path: '/unstable' });
    const second = await created.value.request({ path: '/unstable' });
    const third = await created.value.request({ path: '/unstable' });

    expect(first).toMatchObject({ ok: false, error: { kind: 'fetch_failed' } });
    expect(second).toMatchObject({
      ok: false,
      error: {
        kind: 'unexpected_status',
        statusCode: 503,
        body: 'upstream unavailable'
      }
    });
    expect(third).toMatchObject({ ok: false, error: { kind: 'circuit_open' } });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('request propagates invalid_json from client', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response('{', {
          status: HTTP_OK,
          headers: { 'Content-Type': 'application/json' }
        })
      )
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({ path: '/x' });
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error.kind).toBe('invalid_json');
  });

  it('request returns timeout when timeoutMs is exceeded', async () => {
    const fetchImpl = vi.fn((_: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    });
    const created = createTrembita({
      ...clientOptions,
      fetchImpl
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({
      path: '/slow',
      timeoutMs: 10
    });
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error).toEqual({
      kind: 'timeout',
      timeoutMs: 10
    });
  });

  it('request uses init-level timeout when request timeout not provided', async () => {
    const fetchImpl = vi.fn((_: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    });
    const created = createTrembita({
      ...clientOptions,
      timeoutMs: 10,
      fetchImpl
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({ path: '/slow' });
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error).toEqual({
      kind: 'timeout',
      timeoutMs: 10
    });
  });

  it('opens circuit breaker after consecutive failures', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new Error('network')));
    const created = createTrembita({
      ...clientOptions,
      fetchImpl,
      circuitBreaker: {
        failureThreshold: 2,
        cooldownMs: 1_000
      }
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    const first = await created.value.request({ path: '/unstable' });
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.error.kind).toBe('fetch_failed');
    }

    const second = await created.value.request({ path: '/unstable' });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.error.kind).toBe('fetch_failed');
    }

    const third = await created.value.request({ path: '/unstable' });
    expect(third.ok).toBe(false);
    if (third.ok) {
      return;
    }
    expect(third.error.kind).toBe('circuit_open');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('counts invalid_json failures in circuit breaker', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response('{', {
          status: HTTP_OK,
          headers: { 'Content-Type': 'application/json' }
        })
      )
    );
    const created = createTrembita({
      ...clientOptions,
      fetchImpl,
      circuitBreaker: {
        failureThreshold: 1,
        cooldownMs: 1_000
      }
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    const first = await created.value.request({ path: '/broken-json' });
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.error.kind).toBe('invalid_json');
    }

    const second = await created.value.request({ path: '/broken-json' });
    expect(second.ok).toBe(false);
    if (second.ok) {
      return;
    }
    expect(second.error.kind).toBe('circuit_open');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('counts timeout failures in circuit breaker', async () => {
    const fetchImpl = vi.fn((_: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    });
    const created = createTrembita({
      ...clientOptions,
      fetchImpl,
      circuitBreaker: {
        failureThreshold: 1,
        cooldownMs: 1_000
      }
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const first = await created.value.request({
      path: '/slow',
      timeoutMs: 10
    });
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.error.kind).toBe('timeout');
    }

    const second = await created.value.request({
      path: '/slow',
      timeoutMs: 10
    });
    expect(second.ok).toBe(false);
    if (second.ok) {
      return;
    }
    expect(second.error.kind).toBe('circuit_open');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('resets circuit breaker failure count after success', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockRejectedValueOnce(new Error('network'))
      .mockRejectedValueOnce(new Error('network'));
    const created = createTrembita({
      ...clientOptions,
      fetchImpl,
      circuitBreaker: {
        failureThreshold: 2,
        cooldownMs: 1_000
      }
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    const r1 = await created.value.request({ path: '/unstable' });
    expect(r1.ok).toBe(false);
    const r2 = await created.value.request({ path: '/unstable' });
    expect(r2.ok).toBe(true);
    const r3 = await created.value.request({ path: '/unstable' });
    expect(r3.ok).toBe(false);
    if (!r3.ok) {
      expect(r3.error.kind).toBe('fetch_failed');
    }
    const r4 = await created.value.request({ path: '/unstable' });
    expect(r4.ok).toBe(false);
    if (!r4.ok) {
      expect(r4.error.kind).toBe('fetch_failed');
    }
  });

  it('accepts external abort signal', async () => {
    const fetchImpl = vi.fn((_: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_, reject) => {
        if (init?.signal?.aborted) {
          reject(new Error('aborted'));
          return;
        }
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    });
    const created = createTrembita({
      ...clientOptions,
      fetchImpl
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const abortController = new AbortController();
    const reqPromise = created.value.request({
      path: '/signal',
      signal: abortController.signal
    });
    abortController.abort();
    const res = await reqPromise;
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error.kind).toBe('fetch_failed');
  });

  it('handles already-aborted external signal', async () => {
    const fetchImpl = vi.fn((_: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_, reject) => {
        if (init?.signal?.aborted) {
          reject(new Error('aborted'));
          return;
        }
        reject(new Error('expected aborted signal'));
      });
    });
    const created = createTrembita({
      ...clientOptions,
      fetchImpl
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const abortController = new AbortController();
    abortController.abort();
    const res = await created.value.request({
      path: '/signal-aborted',
      signal: abortController.signal
    });
    expect(res.ok).toBe(false);
    if (res.ok) {
      return;
    }
    expect(res.error.kind).toBe('fetch_failed');
  });

  it('allows requests again after circuit breaker cooldown', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(() => Promise.reject(new Error('network')));
    const created = createTrembita({
      ...clientOptions,
      fetchImpl,
      circuitBreaker: {
        failureThreshold: 1,
        cooldownMs: 50
      }
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      vi.useRealTimers();
      return;
    }
    const first = await created.value.request({ path: '/unstable' });
    expect(first.ok).toBe(false);
    const second = await created.value.request({ path: '/unstable' });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.error.kind).toBe('circuit_open');
    }

    vi.advanceTimersByTime(51);

    const third = await created.value.request({ path: '/unstable' });
    expect(third.ok).toBe(false);
    if (!third.ok) {
      expect(third.error.kind).toBe('fetch_failed');
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('parses empty response body as undefined', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response('', { status: HTTP_OK }))
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const res = await created.value.request({ path: '/' });
    expect(res.ok).toBe(true);
    if (!res.ok) {
      return;
    }
    expect(res.value).toBeUndefined();
  });

  it('parses a 204 response body as undefined', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 204 }))
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    const res = await created.value.request({
      path: '/no-content',
      expectedCodes: [204]
    });

    expect(res).toEqual({ ok: true, value: undefined });
  });

  it('omits query string when all query values are nullish', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response('{}', { status: HTTP_OK }))
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    await created.value.client({
      path: '/only-null',
      query: { a: null, b: undefined }
    });
    const [onlyNullUrl] = getFetchMockArgs(fetchImpl);
    expect(fetchInputToString(onlyNullUrl)).toBe(
      'https://example.com/api/only-null'
    );
  });

  it('skips null and undefined query params', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response('{}', { status: HTTP_OK }))
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    await created.value.client({
      path: '/x',
      query: { a: null, b: undefined, c: '1' }
    });
    const [queryUrl] = getFetchMockArgs(fetchImpl);
    expect(fetchInputToString(queryUrl)).toBe('https://example.com/api/x?c=1');
  });

  it('allows string body without forcing json content-type when set', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response('ok', { status: HTTP_OK }))
    );
    const created = createTrembita({ ...clientOptions, fetchImpl });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    await created.value.client({
      path: '/p',
      method: 'PUT',
      body: 'plain',
      headers: { 'Content-Type': 'text/plain' }
    });
    const [, putInit] = getFetchMockArgs(fetchImpl);
    expect(putInit?.body).toBe('plain');
  });
});

describe('createTrembita with a retrying fetchImpl', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns timeout during backoff without another attempt', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(() => Promise.reject(new Error('network')));
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      timeoutMs: 50,
      fetchImpl: createRetryingFetch(fetchImpl, {
        maxAttempts: 3,
        baseDelayMs: 1000,
        jitter: false
      })
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const pending = created.value.request({ path: '/slow' });
    await vi.advanceTimersByTimeAsync(50);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toEqual({
      ok: false,
      error: { kind: 'timeout', timeoutMs: 50 }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('per-request retry', () => {
  const retry = { maxAttempts: 3, baseDelayMs: 1000, jitter: false };
  const unavailable = (): Promise<Response> =>
    Promise.resolve(new Response('{"e":1}', { status: 503 }));
  const offline = (): Promise<Response> => Promise.reject(new Error('network'));

  const clientFor = (
    fetchImpl: typeof fetch,
    extra: Readonly<Record<string, unknown>> = {}
  ) => {
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl,
      ...extra
    });
    if (!created.ok) {
      expect.unreachable('client options are valid');
    }
    return created.value;
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries until success', async () => {
    const fetchImpl = vi
      .fn(unavailable)
      .mockImplementationOnce(unavailable)
      .mockImplementationOnce(() => Promise.resolve(new Response('{"a":1}')));
    const pending = clientFor(fetchImpl).request({ path: '/x', retry });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toEqual({ ok: true, value: { a: 1 } });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('returns unexpected_status of the last response when exhausted', async () => {
    const fetchImpl = vi.fn(unavailable);
    const pending = clientFor(fetchImpl).request({ path: '/x', retry });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await pending).toMatchObject({
      ok: false,
      error: { kind: 'unexpected_status', statusCode: 503, body: { e: 1 } }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('applies to client() and not to a later call without retry', async () => {
    const fetchImpl = vi.fn(unavailable);
    const api = clientFor(fetchImpl);
    const pending = api.client({ path: '/x', retry });
    await vi.advanceTimersByTimeAsync(3000);
    await pending;
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    await api.client({ path: '/x' });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('bounds all attempts and backoff with one timeout', async () => {
    const fetchImpl = vi.fn(offline);
    const pending = clientFor(fetchImpl).request({
      path: '/x',
      timeoutMs: 1500,
      retry
    });
    await vi.advanceTimersByTimeAsync(1500);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toEqual({
      ok: false,
      error: { kind: 'timeout', timeoutMs: 1500 }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('stops backoff on caller abort', async () => {
    const fetchImpl = vi.fn(offline);
    const controller = new AbortController();
    const pending = clientFor(fetchImpl).request({
      path: '/x',
      signal: controller.signal,
      retry
    });
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    expect(await pending).toMatchObject({
      ok: false,
      error: { kind: 'fetch_failed', cause: { name: 'AbortError' } }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts an exhausted call as one circuit breaker failure', async () => {
    const fetchImpl = vi.fn(offline);
    const api = clientFor(fetchImpl, {
      circuitBreaker: { failureThreshold: 2, cooldownMs: 60_000 }
    });
    const run = async () => {
      const pending = api.request({ path: '/x', retry });
      await vi.advanceTimersByTimeAsync(3000);
      return pending;
    };

    expect(await run()).toMatchObject({ error: { kind: 'fetch_failed' } });
    expect(await run()).toMatchObject({ error: { kind: 'fetch_failed' } });
    expect(await run()).toMatchObject({ error: { kind: 'circuit_open' } });
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });
});

describe('fetch settings', () => {
  const respond = (): Promise<Response> =>
    Promise.resolve(new Response('{"a":1}'));
  const clientFor = (options: Readonly<Record<string, unknown>>) => {
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      ...options
    });
    if (!created.ok) {
      expect.unreachable('client options are valid');
    }
    return created.value;
  };

  it('passes client defaults to every attempt and lets a request override them', async () => {
    const fetchImpl = vi
      .fn(respond)
      .mockImplementationOnce(() =>
        Promise.resolve(new Response('', { status: 503 }))
      );
    const client = clientFor({
      fetchImpl,
      redirect: 'error',
      cache: 'no-store'
    });

    await client.request({
      path: '/x',
      redirect: 'manual',
      credentials: 'include',
      keepalive: true,
      retry: { maxAttempts: 2, baseDelayMs: 0 }
    });
    await client.client({ path: '/x' });

    const overridden = {
      redirect: 'manual',
      cache: 'no-store',
      credentials: 'include',
      keepalive: true
    };
    expect(getFetchMockArgs(fetchImpl, 0)[1]).toMatchObject(overridden);
    expect(getFetchMockArgs(fetchImpl, 1)[1]).toMatchObject(overridden);
    expect(getFetchMockArgs(fetchImpl, 2)[1]).toMatchObject({
      redirect: 'error',
      cache: 'no-store'
    });
  });

  it('adds no keys to the fetch init when they are not set', async () => {
    const fetchImpl = vi.fn(respond);
    await clientFor({ fetchImpl }).request({ path: '/x', redirect: undefined });
    expect(Object.keys(getFetchMockArgs(fetchImpl)[1] ?? {}).sort()).toEqual([
      'body',
      'headers',
      'method'
    ]);
  });

  it('never contacts the redirect target when redirect is error', async () => {
    const paths: string[] = [];
    const server = createServer((request, response) => {
      paths.push(request.url ?? '');
      if (request.url === '/from') {
        response.writeHead(302, { location: '/to' }).end();
      } else {
        response.end('{"a":1}');
      }
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const { port } = server.address() as AddressInfo;
      const client = clientFor({
        endpoint: `http://127.0.0.1:${String(port)}`
      });

      const blocked = await client.request({
        path: '/from',
        redirect: 'error'
      });
      expect(blocked).toMatchObject({ error: { kind: 'fetch_failed' } });
      expect(paths).toEqual(['/from']);

      const followed = await client.request({ path: '/from' });
      expect(followed).toEqual({ ok: true, value: { a: 1 } });
    } finally {
      server.close();
    }
  });
});

describe('maxResponseBytes', () => {
  // 'é' is one character but two bytes, so this body is 10 bytes long.
  const body = new TextEncoder().encode('{"a":"é"}');
  const streamed = (
    status = 200,
    cancel: () => void | Promise<void> = () => undefined
  ) => {
    let sent = 0;
    return new Response(
      new ReadableStream<Uint8Array>(
        {
          pull: (controller) => {
            if (sent === body.length) {
              controller.close();
              return;
            }
            sent += 1;
            controller.enqueue(body.slice(sent - 1, sent));
          },
          cancel
        },
        { highWaterMark: 0 }
      ),
      { status }
    );
  };
  const clientFor = (options: Readonly<Record<string, unknown>>) => {
    const created = createTrembita({
      endpoint: 'https://example.com/api',
      fetchImpl: () => Promise.resolve(streamed()),
      ...options
    });
    if (!created.ok) {
      expect.unreachable('client options are valid');
    }
    return created.value;
  };

  it('accepts a chunked body of exactly the limit and rejects one byte more', async () => {
    expect(body).toHaveLength(10);
    const client = clientFor({ maxResponseBytes: 10 });
    expect(await client.request({ path: '/x' })).toEqual({
      ok: true,
      value: { a: 'é' }
    });
    expect(await client.request({ path: '/x', maxResponseBytes: 9 })).toEqual({
      ok: false,
      error: {
        kind: 'response_too_large',
        maxResponseBytes: 9,
        statusCode: 200
      }
    });
  });

  it('cancels the stream, without waiting for it, on error statuses too', async () => {
    const cancel = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('cancel failed'))
      .mockReturnValueOnce(new Promise(() => undefined));
    const client = clientFor({
      maxResponseBytes: 4,
      fetchImpl: () => Promise.resolve(streamed(500, cancel))
    });
    for (const calls of [1, 2]) {
      expect(await client.request({ path: '/x' })).toMatchObject({
        error: { kind: 'response_too_large', statusCode: 500 }
      });
      expect(cancel).toHaveBeenCalledTimes(calls);
    }
  });

  it('accepts a response without a body when the limit is 0', async () => {
    const client = clientFor({
      maxResponseBytes: 0,
      fetchImpl: () => Promise.resolve(new Response(null, { status: 204 }))
    });
    expect(await client.client({ path: '/x' })).toMatchObject({
      ok: true,
      value: { statusCode: 204, body: undefined }
    });
  });

  it('logs the failure and counts it in the circuit breaker', async () => {
    const error = vi.fn();
    const client = clientFor({
      maxResponseBytes: 1,
      log: { error },
      circuitBreaker: { failureThreshold: 1, cooldownMs: 1_000 }
    });
    await client.request({ path: '/x' });
    expect(error).toHaveBeenCalledExactlyOnceWith(
      'request:response_too_large',
      {
        endpoint: 'https://example.com/api',
        path: '/x',
        statusCode: 200,
        durationMs: expect.any(Number) as number,
        maxResponseBytes: 1,
        errorKind: 'response_too_large'
      }
    );
    expect(await client.request({ path: '/x' })).toMatchObject({
      error: { kind: 'circuit_open' }
    });
  });

  it('returns timeout when a body within the limit stalls', async () => {
    const client = clientFor({
      maxResponseBytes: 10,
      timeoutMs: 20,
      fetchImpl: (_url: unknown, init: RequestInit) =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start: (controller) => {
                init.signal?.addEventListener('abort', () => {
                  controller.error(new Error('aborted'));
                });
              }
            })
          )
        )
    });
    expect(await client.request({ path: '/x' })).toMatchObject({
      error: { kind: 'timeout' }
    });
  });

  it.each([-1, Number.NaN, Infinity, 1.5, '10', null])(
    'rejects %s as a limit instead of ignoring it',
    async (maxResponseBytes) => {
      expect(
        createTrembita({ endpoint: 'https://example.com', maxResponseBytes })
      ).toEqual({ ok: false, error: { kind: 'invalid_max_response_bytes' } });

      const fetchImpl = vi.fn();
      const options = {
        path: '/x',
        maxResponseBytes
      } as unknown as TrembitaFetchOptions;
      expect(await clientFor({ fetchImpl }).request(options)).toEqual({
        ok: false,
        error: {
          kind: 'invalid_request_options',
          reason: 'invalid_max_response_bytes'
        }
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  );
});

describe('unserializable request bodies', () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;

  it.each([
    ['BigInt', { n: 1n }],
    ['circular', circular],
    ['function', () => undefined]
  ])(
    'returns an error for a %s body, sends nothing and leaves the breaker closed',
    async (_name, body) => {
      const fetchImpl = vi.fn(() => Promise.resolve(new Response('{"id":1}')));
      const created = createTrembita({
        endpoint: 'https://api.example.test',
        fetchImpl,
        circuitBreaker: { failureThreshold: 1, cooldownMs: 60_000 }
      });
      if (!created.ok) throw new Error(created.error.kind);

      expect(
        await created.value.request({ path: '/', method: 'POST', body })
      ).toEqual({
        ok: false,
        error: {
          kind: 'invalid_request_options',
          reason: 'unserializable_body'
        }
      });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(await created.value.request({ path: '/' })).toEqual({
        ok: true,
        value: { id: 1 }
      });
    }
  );
});
