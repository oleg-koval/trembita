import assert from 'node:assert/strict';
import {
  createOpenapiClient,
  requestOpenapiPath,
  type RequestOpenapiPathError
} from '@trembita/openapi';
import {
  createTrembita,
  requestWithStandardSchema,
  validateStandardSchema,
  type TrembitaInitError,
  type TrembitaValidationError
} from 'trembita';

import { startFixtureServer } from './fixtureServer.js';
import type { paths } from './paths.js';
import { userSchema } from './userSchema.js';

type GetUserParams = paths['/users/{userId}']['get']['parameters']['path'];

const template = '/users/{userId}' satisfies keyof paths;

type Failure =
  TrembitaInitError | RequestOpenapiPathError | TrembitaValidationError;

// No default branch: a new error kind becomes a compile error here.
const describeFailure = (error: Failure): string => {
  switch (error.kind) {
    case 'missing_options':
    case 'options_not_object':
    case 'missing_endpoint':
    case 'endpoint_not_string':
    case 'invalid_max_response_bytes':
      return error.kind;
    case 'endpoint_invalid_url':
      return `invalid endpoint (${error.reason})`;
    case 'invalid_request_options':
      return `invalid request (${error.reason})`;
    case 'openapi_path_unexpanded':
      return `missing path parameters: ${error.segments.join(', ')}`;
    case 'fetch_failed':
      return 'network failure';
    case 'timeout':
      return `no answer within ${String(error.timeoutMs)} ms`;
    case 'circuit_open':
      return `circuit open for ${String(error.retryAfterMs)} ms`;
    case 'invalid_json':
      return 'response is not valid JSON';
    case 'response_too_large':
      return `response is larger than ${String(error.maxResponseBytes)} bytes`;
    case 'unexpected_status':
      return `HTTP ${String(error.statusCode)}`;
    case 'validation_failed':
      return error.issues.map((issue) => issue.message).join(', ');
  }
};

const report = (error: Failure): void => {
  console.log(`${error.kind}: ${describeFailure(error)}`);
};

const server = await startFixtureServer();
try {
  // Core package: you supply the path and get `unknown` back.
  const created = createTrembita({ endpoint: server.url });
  assert.ok(created.ok);
  const api = created.value;

  const fromCore = await requestWithStandardSchema(
    api,
    { path: '/users/ada' },
    userSchema
  );
  assert.ok(fromCore.ok);
  assert.equal(fromCore.value.name, 'Ada Lovelace');

  // Optional @trembita/openapi: expand a template from `paths`, then validate.
  const getUser = (params: GetUserParams, timeoutMs = 2_000) =>
    requestOpenapiPath(api, template, params, {
      expectedCodes: [200],
      timeoutMs
    });

  const found = await getUser({ userId: 'ada' });
  assert.ok(found.ok);
  const user = await validateStandardSchema(found.value, userSchema);
  assert.ok(user.ok);
  assert.equal(user.value.name, 'Ada Lovelace');

  // Optional typed client: paths, parameters and body all come from `paths`.
  const typed = createOpenapiClient<paths>({ endpoint: server.url });
  assert.ok(typed.ok);
  const fromClient = await typed.value.GET('/users/{userId}', {
    params: { userId: 'ada' }
  });
  assert.ok(fromClient.ok);
  assert.equal(fromClient.value.name, 'Ada Lovelace');

  const badInit = createTrembita({ endpoint: 'ftp://example.test' });
  assert.ok(!badInit.ok);
  assert.equal(badInit.error.kind, 'endpoint_invalid_url');
  report(badInit.error);

  // `requestOpenapiPath` does not tie `params` to the template, so this compiles.
  const unexpanded = await requestOpenapiPath(api, template, {}, {});
  assert.ok(!unexpanded.ok);
  assert.equal(unexpanded.error.kind, 'openapi_path_unexpanded');
  report(unexpanded.error);

  const hangup = await getUser({ userId: 'hangup' });
  assert.ok(!hangup.ok);
  assert.equal(hangup.error.kind, 'fetch_failed');
  report(hangup.error);

  const slow = await getUser({ userId: 'slow' }, 100);
  assert.ok(!slow.ok);
  assert.equal(slow.error.kind, 'timeout');
  report(slow.error);

  const broken = await getUser({ userId: 'broken-json' });
  assert.ok(!broken.ok);
  assert.equal(broken.error.kind, 'invalid_json');
  report(broken.error);

  const missing = await getUser({ userId: 'nobody' });
  assert.ok(!missing.ok);
  assert.equal(missing.error.kind, 'unexpected_status');
  assert.equal(missing.error.statusCode, 404);
  report(missing.error);

  const wrongShape = await getUser({ userId: 'wrong-shape' });
  assert.ok(wrongShape.ok);
  const rejected = await validateStandardSchema(wrongShape.value, userSchema);
  assert.ok(!rejected.ok);
  assert.equal(rejected.error.kind, 'validation_failed');
  report(rejected.error);

  console.log('every branch behaved as expected');
} finally {
  await server.close();
}
