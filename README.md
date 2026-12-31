# trembita

![Trembita banner](./assets/banner.png)

[![Code Quality](https://github.com/oleg-koval/trembita/actions/workflows/code-quality.yml/badge.svg?branch=main)](https://github.com/oleg-koval/trembita/actions/workflows/code-quality.yml)
[![Coverage Status](https://coveralls.io/repos/github/oleg-koval/trembita/badge.svg?branch=main)](https://coveralls.io/github/oleg-koval/trembita?branch=main)
[![npm version](https://img.shields.io/npm/v/trembita/latest.svg)](https://www.npmjs.com/package/trembita)
[![API docs](https://img.shields.io/badge/docs-GitHub%20Pages-24292e)](https://oleg-koval.github.io/trembita/)

A **TypeScript client for calling third-party JSON APIs** from Node or the
browser, built on `fetch`. Timeouts, network errors, unexpected statuses and
malformed responses come back as typed values you branch on instead of
exceptions you have to remember to catch. Timeouts, retries, a circuit breaker
and response validation are built in, with no runtime dependencies.

Have an OpenAPI document? [`@trembita/openapi`](#openapi-client) adds typed
paths and lets you set the timeout, retries and response schema for each
operation.

> **Deprecated.** Don't start new projects with `trembita` or
> `@trembita/openapi`. Use [`ky`](https://github.com/sindresorhus/ky) instead;
> see [Moving to ky](#moving-to-ky). Published versions stay on npm and keep
> working, but no new features are planned.

[Moving to ky](#moving-to-ky) · [Install](#install) · [Example](#example) ·
[OpenAPI client](#openapi-client) ·
[When to use something else](#when-to-use-something-else) ·
[Error handling](#error-handling) · [API reference](#api-reference) ·
[Guides](#guides-and-examples) · [Migration from v1](#migration-from-v1x)

## Moving to ky

With ky 2, which needs Node 22 or later:

```typescript
import ky from 'ky';
import { z } from 'zod'; // or any Standard Schema validator

const Repository = z.object({ full_name: z.string() });

const github = ky.create({
  totalTimeout: 5_000, // the whole call, like timeoutMs
  timeout: false, // otherwise ky also stops each attempt after 10 seconds
  retry: 0 // trembita only retried when asked; ky retries by default
});

const repo = await github
  .get('https://api.github.com/repos/nodejs/node')
  .json(Repository);
```

On older Node versions, use ky 1, which has no `totalTimeout` and ignores a
schema passed to `.json()`:

```typescript
const body = await ky
  .get('https://api.github.com/repos/nodejs/node', { timeout: 5_000, retry: 0 })
  .json();
const repo = Repository.parse(body);
```

Its `timeout` applies to each attempt and doesn't cover reading the body.

What changes for your code:

- **Failures are thrown.** Replace `if (!result.ok)` with `try`/`catch` and
  check for `HTTPError`, `TimeoutError`, `NetworkError` or
  `SchemaValidationError`. ky 1 only exports the first two.
- **Any 2xx status is a success, and everything else throws.** To accept another
  status, as `expectedCodes: [404]` did, pass
  `throwHttpErrors: (status) => status !== 404`. To accept only some 2xx
  statuses, check `response.status` yourself.
- **Retries are on by default** for methods such as `GET`, `PUT` and `DELETE`.
  When you turn them on, ky also follows the `Retry-After` header.
- **There is no circuit breaker.** Add one separately if you need it.

For `@trembita/openapi`, keep the types that `openapi-typescript` generates and
use [`openapi-fetch`](https://openapi-ts.dev/openapi-fetch/), which reads the
same `paths` type.

## Install

```shell
npm install trembita
```

### Requirements

- Node 20.10 or later, or a browser build made with a bundler.
- ESM only. From CommonJS, use `await import('trembita')`.

## Example

This calls the public GitHub API, so you can run it as is. It uses
[Zod](https://zod.dev) (`npm install zod`), but any
[Standard Schema](https://github.com/standard-schema/standard-schema) v1
validator works.

```typescript
import { createTrembita, requestWithStandardSchema } from 'trembita';
import { z } from 'zod';

const Repository = z.object({
  full_name: z.string(),
  stargazers_count: z.number()
});

const github = createTrembita({
  endpoint: 'https://api.github.com',
  timeoutMs: 5_000
});
if (!github.ok) throw new Error(github.error.kind);

const repo = await requestWithStandardSchema(
  github.value,
  {
    path: '/repos/nodejs/node',
    expectedCodes: [200],
    retry: { maxAttempts: 3, baseDelayMs: 200 }
  },
  Repository
);

if (repo.ok) {
  // Typed and checked at runtime: { full_name: string; stargazers_count: number }
  console.log(repo.value.full_name, repo.value.stargazers_count);
} else {
  switch (repo.error.kind) {
    case 'unexpected_status':
      console.error('GitHub answered', repo.error.statusCode);
      break;
    case 'timeout':
      console.error('No answer within', repo.error.timeoutMs, 'ms');
      break;
    case 'validation_failed':
      console.error('Response changed shape', repo.error.issues);
      break;
    default:
      console.error(repo.error.kind);
  }
}
```

- `timeoutMs` covers the whole call, including every retry and the waits between
  them.
- Retries wait for the exponential backoff you configure. A `Retry-After` header
  from the server is ignored.
- Without a schema, `github.value.request(...)` returns the body as `unknown`.
- Values are inserted into `path` as given. Encode untrusted ones with
  `encodeURIComponent` and reject `.` and `..`, which encoding leaves unchanged.

## OpenAPI client

`@trembita/openapi` works with the `paths` types that
[`openapi-typescript`](https://github.com/openapi-ts/openapi-typescript)
generates from your OpenAPI document.

```shell
npm install trembita @trembita/openapi
```

```typescript
import { createOpenapiClient } from '@trembita/openapi';
import { z } from 'zod';
import type { paths } from './paths.js'; // generated by openapi-typescript

const users = createOpenapiClient<paths>({
  endpoint: 'https://api.example.com',
  policies: {
    'GET /users/{userId}': {
      timeoutMs: 2_000,
      retry: { maxAttempts: 3, baseDelayMs: 100 }
    }
  },
  responseSchemas: {
    'GET /users/{userId} 200': z.object({ id: z.string() })
  }
});
if (!users.ok) throw new Error(users.error.kind);

const user = await users.value.GET('/users/{userId}', {
  params: { userId: 'alice' }
});

if (user.ok) console.log(user.value.id);
else console.error(user.error.kind);
```

Only operations that set `retry` are retried, so a `POST` is never repeated
unless you ask for it. Responses without an entry in `responseSchemas` are typed
from the document but not checked at runtime.

See the [package README](packages/openapi/README.md) for typed error bodies and
all options, or the
[runnable integration example](examples/openapi-integration/README.md).

## When to use something else

Trembita reads whole JSON responses. Use `fetch` or another client if you need
streaming, file uploads, response headers or non-JSON success bodies, or if your
codebase prefers exceptions. The [decision guide](./DECISION_GUIDE.md) has the
full list.

## Testing

Pass `fetchImpl` to test your integration without the network or global mocks:

```typescript
import { createTrembita } from 'trembita';
import { expect, it, vi } from 'vitest';

it('returns the parsed body', async () => {
  const fetchImpl = vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify({ id: 1 }), { status: 200 }))
  );
  const api = createTrembita({ endpoint: 'https://api.test', fetchImpl });
  if (!api.ok) throw new Error(api.error.kind);

  const item = await api.value.request({ path: '/items/1' });

  expect(item).toEqual({ ok: true, value: { id: 1 } });
  expect(fetchImpl).toHaveBeenCalledOnce();
});
```

## Error handling

Every operation returns a `Result<T, E>`: either `{ ok: true, value }` or
`{ ok: false, error }`. Narrow the error with `error.kind`.

From `createTrembita`:

| `error.kind`                 | When                                                  |
| ---------------------------- | ----------------------------------------------------- |
| `missing_options`            | No options passed to `createTrembita`                 |
| `options_not_object`         | Options is not an object                              |
| `missing_endpoint`           | `endpoint` field is missing                           |
| `endpoint_not_string`        | `endpoint` is not a string                            |
| `endpoint_invalid_url`       | `endpoint` URL cannot be parsed or bad scheme         |
| `invalid_max_response_bytes` | `maxResponseBytes` is not a whole number of 0 or more |

From requests:

| `error.kind`              | When                                                                                                     |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `invalid_request_options` | Missing or invalid `path`/`url`, invalid `maxResponseBytes`, or a `body` that cannot be turned into JSON |
| `fetch_failed`            | Network error (DNS, connection reset) or aborted request                                                 |
| `timeout`                 | Request exceeded configured timeout                                                                      |
| `circuit_open`            | Circuit breaker is open; request short-circuited                                                         |
| `invalid_json`            | Response body is not valid JSON                                                                          |
| `response_too_large`      | Response body is larger than `maxResponseBytes`                                                          |
| `unexpected_status`       | HTTP status not in `expectedCodes`                                                                       |
| `validation_failed`       | Body rejected by the schema, or the schema threw (validation helpers only)                               |

## API reference

Full TypeDoc documentation is published at
[oleg-koval.github.io/trembita](https://oleg-koval.github.io/trembita/) (core
`trembita` entry only). `@trembita/openapi` types are published with that
package — see [packages/openapi/README.md](packages/openapi/README.md).

### `createTrembita(options)`

Creates a client bound to a base URL.

| Option             | Type                                               | Default            | Description                          |
| ------------------ | -------------------------------------------------- | ------------------ | ------------------------------------ |
| `endpoint`         | `string` (required)                                | —                  | Base URL for all requests            |
| `fetchImpl`        | `typeof fetch`                                     | `globalThis.fetch` | Custom fetch for testing             |
| `log`              | `Logger`                                           | no-op logger       | Logger with `trace`..`error`.        |
| `timeoutMs`        | `number`                                           | —                  | Default timeout for requests         |
| `circuitBreaker`   | `{ failureThreshold: number; cooldownMs: number }` | —                  | Optional consecutive-failure breaker |
| `maxResponseBytes` | `number`                                           | — (no limit)       | Largest response body to accept      |

`redirect`, `credentials`, `cache` and `keepalive` are also accepted and become
the default for every request. For server-side calls to a fixed host, consider
`redirect: 'error'`: a redirect then returns `fetch_failed` instead of sending
the request to another address.

Set `maxResponseBytes` when you call an API you do not control. Trembita stops
reading once the limit is passed and returns `response_too_large`, for error
statuses too. The limit counts bytes after decompression. The circuit breaker
counts it as a failure.

Returns `Result<TrembitaClient, TrembitaInitError>`.

### Logging contract

Logging is opt-in: without `log`, trembita writes nothing to the console. With
it, each event calls the method for its level as `method(event, details)`:

| Event                        | Level   | Fields in `details`                                                             |
| ---------------------------- | ------- | ------------------------------------------------------------------------------- |
| `request:start`              | `debug` | `endpoint`, `path`, `method`, `headers`                                         |
| `request:success`            | `info`  | `endpoint`, `path`, `statusCode`, `durationMs`                                  |
| `request:unexpected_status`  | `warn`  | `endpoint`, `path`, `statusCode`, `expectedCodes`                               |
| `request:circuit_open`       | `warn`  | `endpoint`, `path`, `retryAfterMs`                                              |
| `request:fetch_failed`       | `error` | `endpoint`, `path`, `durationMs`, `errorKind`                                   |
| `request:invalid_json`       | `error` | `endpoint`, `path`, `statusCode`, `durationMs`, `errorKind`                     |
| `request:response_too_large` | `error` | `endpoint`, `path`, `statusCode`, `durationMs`, `maxResponseBytes`, `errorKind` |
| `request:timeout`            | `error` | `endpoint`, `path`, `durationMs`, `timeoutMs`                                   |

- `request:success` means a response was received and parsed, whatever its
  status. It also fires before `request:unexpected_status`.
- `request:unexpected_status` comes from `request()` only, not `client()`.
- `request:circuit_open` means nothing was sent, so there is no `request:start`.
- Invalid request options (a missing or non-string `path`) emit no event.
- Request and response bodies are never logged, and neither is the `query` /
  `qs` option. `path` is logged as you pass it, so keep secrets out of it.
- These request headers are logged as `[REDACTED]`: `authorization`, `cookie`,
  `set-cookie`, `x-api-key`, `proxy-authorization`. All others are logged as is.
- A logger method that throws is ignored and does not change the `Result`.
  Methods are called without `this`, so wrap any that depend on it.

```typescript
import { createTrembita, type Logger } from 'trembita';

const log: Logger = {
  warn: (event, details) => console.warn(event, details),
  error: (event, details) => console.error(event, details)
};

const api = createTrembita({ endpoint: 'https://api.example.com/v1', log });
```

### `request(options)`

Sends a request and returns the parsed JSON body if the status matches
`expectedCodes` (default: `[200, 201]`).

Returns `Promise<Result<unknown, TrembitaRequestError>>`.

### `client(options)`

Sends a request and returns `{ statusCode, body, path }` regardless of status.
Use it when you need the raw status, for example in a health check.

An empty response body (including `204 No Content`) becomes `undefined`. For
non-empty bodies, Trembita first attempts JSON parsing, even when a server
mislabels valid JSON. If parsing fails and the server explicitly declares a
non-JSON content type, Trembita preserves the text body so `request()` can
report an `unexpected_status` with the HTTP status and readable error body.
Malformed `application/json` (including `+json`) and bodies without a content
type still return `invalid_json`.

Returns `Promise<Result<TrembitaHttpResponse, TrembitaSendError>>`.

### Standard Schema, retries, tracing (core)

These ship from `trembita` and are also re-exported from `@trembita/openapi` for
OpenAPI-shaped call sites:

| Export                      | Role                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `validateStandardSchema`    | Run a [Standard Schema](https://github.com/standard-schema/standard-schema) v1 `validate` → `Result` (no throw). |
| `requestWithStandardSchema` | `request` + optional response body validation.                                                                   |
| `createRetryingFetch`       | Wrap `fetch` with backoff retries for status / transport failures.                                               |
| `traceContextHeaders`       | Build `traceparent` / `tracestate` headers (W3C Trace Context).                                                  |

### Request options

| Option             | Type                          | Default                  |
| ------------------ | ----------------------------- | ------------------------ |
| `path` or `url`    | `string`                      | — (required)             |
| `method`           | `string`                      | `GET` / `POST` with body |
| `headers`          | `Record<string, string>`      | `{}`                     |
| `query` or `qs`    | `Record<string, string\|...>` | —                        |
| `body`             | `unknown`                     | —                        |
| `expectedCodes`    | `number[]`                    | `[200, 201]`             |
| `timeoutMs`        | `number`                      | init `timeoutMs`         |
| `signal`           | `AbortSignal`                 | —                        |
| `retry`            | `RetryFetchOptions`           | — (single attempt)       |
| `maxResponseBytes` | `number`                      | init `maxResponseBytes`  |
| `redirect`         | `follow`, `error`, `manual`   | init value, then `fetch` |
| `credentials`      | as in `fetch`                 | init value, then `fetch` |
| `cache`            | as in `fetch`                 | init value, then `fetch` |
| `keepalive`        | `boolean`                     | init value, then `fetch` |

`retry` applies to that call only and takes the same options as
`createRetryingFetch`:

```typescript
const result = await api.value.request({
  path: '/items',
  timeoutMs: 5_000,
  retry: { maxAttempts: 3, baseDelayMs: 200 }
});
```

`timeoutMs` bounds the whole call, including every attempt and backoff delay,
and aborting `signal` ends a pending backoff. The circuit breaker counts one
outcome per call, taken after the last attempt. Retrying a `POST` or another
non-idempotent method can duplicate side effects. If `fetchImpl` is already
wrapped with `createRetryingFetch`, `retry` multiplies the attempts.

`maxAttempts: Infinity` retries until success, so set `timeoutMs` or `signal`
with it. `NaN`, for example from a missing environment variable, means one
attempt.

## Guides and examples

- [Quick start](./QUICK_START.md): install, first request and common patterns.
- [Learning guide](./LEARNING_GUIDE.md): building, testing and extending a
  client.
- [Architecture](./ARCHITECTURE.md): the request pipeline and error flow.
- [Examples](./EXAMPLES.md) by use case, and
  [source files to copy](./examples/README.md).
- [GitHub API example](./examples/github-repository/main.mjs): clone this
  repository and run `npm run example:github -- oleg-koval/trembita`.
- For AI agents: the [agent skill](./SKILL.md), [guide](./AGENT_GUIDE.md) and
  [checklist](./AGENT_CHECKLIST.md).

## Migration from v1.x

This version line is a breaking v2 migration to the functional `Result` API.

| v1                                                     | v2                                                                                                          |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `const T = require('trembita')` / `new Trembita(opts)` | `import { createTrembita } from 'trembita'` then `createTrembita(opts)` → `Result`                          |
| `this.request({ url, qs, expectedCodes })` throwing    | `request({ path or url, query or qs, expectedCodes })` → `Promise<Result<unknown, TrembitaRequestError>>`   |
| `catch (UnexpectedStatusCodeError)`                    | Narrow `!result.ok` and check `result.error.kind === 'unexpected_status'` (prefer `kind`, not message text) |
| `request` / `bluebird` / `validator`                   | `fetch`, `URL`, optional `fetchImpl` for tests                                                              |

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as described in
[SECURITY.md](SECURITY.md).

The trembita is a long Carpathian signal horn, made to be heard at a distance.

## License

MIT © 2018–2026

---

<a href="https://sellwithboost.com" target="_blank" rel="noopener noreferrer">
  <img src="https://sellwithboost.com/badge/listing.svg" alt="Listed on Sell With Boost" style="height: 40px; width: auto;" />
</a>
