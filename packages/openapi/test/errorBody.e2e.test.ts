import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  createOpenapiClient,
  type OpenapiClientError,
  type OpenapiClientOptions,
  type OpenapiUnexpectedStatusError,
  type Result,
  type StandardSchemaV1
} from '../src/index.js';

type User = { id: string };
type BadRequest = { fields: string[] };
type NotFound = { resource: string };
type Problem = { title: string };

type paths = {
  '/users/{userId}': {
    get: {
      parameters: { path: { userId: string } };
      requestBody?: never;
      responses: {
        200: { content: { 'application/json': User } };
        400: { content: { 'application/json': BadRequest } };
        404: { content: { 'application/json': NotFound } };
      };
    };
  };
  '/bare': {
    get: {
      parameters: { path?: never };
      requestBody?: never;
    };
  };
  '/never': {
    get: {
      parameters: { path?: never };
      requestBody?: never;
      responses: never;
    };
  };
  '/jobs': {
    get: {
      parameters: { path?: never };
      requestBody?: never;
      responses: {
        200: { content: { 'application/json': User } };
        default: { content: { 'application/json': Problem } };
      };
    };
  };
};

const schemaFor = <T>(key: keyof T & string): StandardSchemaV1<T> => ({
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value: unknown) =>
      typeof value === 'object' && value !== null && key in value
        ? { value: { ...(value as T), checked: true } }
        : { issues: [{ message: `${key}_missing` }] }
  }
});

const clientFor = (
  status: number,
  body: string,
  options: Partial<OpenapiClientOptions<paths>> = {}
) => {
  const created = createOpenapiClient<paths>({
    endpoint: 'https://api.example.test',
    fetchImpl: () => Promise.resolve(new Response(body, { status })),
    ...options
  });
  if (!created.ok) throw new Error('init failed');
  return created.value;
};

const responseSchemas = {
  'GET /users/{userId} 400': schemaFor<BadRequest>('fields'),
  'GET /users/{userId} 404': schemaFor<NotFound>('resource')
};

const getUser = async (
  status: number,
  body: string,
  options: Partial<OpenapiClientOptions<paths>> = { responseSchemas }
) => {
  const result = await clientFor(status, body, options).GET('/users/{userId}', {
    params: { userId: 'alice' }
  });
  if (result.ok || result.error.kind !== 'unexpected_status') {
    throw new Error('expected unexpected_status');
  }
  return result.error;
};

describe('unexpected_status typed error bodies', () => {
  it('validates a 400 body and narrows it by status', async () => {
    const error = await getUser(400, '{"fields":["id"]}');

    expect(error.statusCode).toBe(400);
    expect(error.body).toEqual({ fields: ['id'] });
    expect(error.validatedBody).toEqual({
      status: 400,
      value: { fields: ['id'], checked: true }
    });
    expect(error).not.toHaveProperty('bodyIssues');
    if (error.validatedBody?.status === 400) {
      expectTypeOf(error.validatedBody.value).toEqualTypeOf<BadRequest>();
    }
  });

  it('validates a 404 body and narrows it by status', async () => {
    const error = await getUser(404, '{"resource":"user"}');

    expect(error.validatedBody).toEqual({
      status: 404,
      value: { resource: 'user', checked: true }
    });
    if (error.validatedBody?.status === 404) {
      expectTypeOf(error.validatedBody.value).toEqualTypeOf<NotFound>();
    }
    expectTypeOf<
      NonNullable<typeof error.validatedBody>['status']
    >().toEqualTypeOf<200 | 400 | 404 | 'default'>();
  });

  it('keeps unexpected_status and adds bodyIssues on a schema mismatch', async () => {
    const error = await getUser(404, '{"other":1}');

    expect(error.kind).toBe('unexpected_status');
    expect(error.body).toEqual({ other: 1 });
    expect(error.bodyIssues).toEqual([{ message: 'resource_missing' }]);
    expect(error).not.toHaveProperty('validatedBody');
  });

  it('adds bodyIssues for a text body with a schema', async () => {
    const error = await getUser(404, 'not here');

    expect(error.body).toBe('not here');
    expect(error.bodyIssues).toEqual([{ message: 'resource_missing' }]);
    expect(error).not.toHaveProperty('validatedBody');
  });

  it('leaves the error unchanged without a schema, including undocumented statuses', async () => {
    const error = await getUser(503, '{"title":"down"}');

    expect(error).toEqual({
      kind: 'unexpected_status',
      operationKey: 'GET /users/{userId}',
      method: 'GET',
      template: '/users/{userId}',
      statusCode: 503,
      body: { title: 'down' },
      request: {
        endpoint: 'https://api.example.test',
        path: '/users/alice',
        expectedCodes: [200]
      }
    });
    expect(Object.keys(error)).not.toContain('validatedBody');
    expect(Object.keys(error)).not.toContain('bodyIssues');
  });

  it('falls back to the default schema and reports status default', async () => {
    const result = await clientFor(503, '{"title":"down"}', {
      responseSchemas: { 'GET /jobs default': schemaFor<Problem>('title') }
    }).GET('/jobs', {});

    expect(result.ok).toBe(false);
    if (result.ok || result.error.kind !== 'unexpected_status') return;
    expect(result.error.validatedBody).toEqual({
      status: 'default',
      value: { title: 'down', checked: true }
    });
    expectTypeOf<
      NonNullable<typeof result.error.validatedBody>['status']
    >().toEqualTypeOf<200 | 'default'>();
    if (result.error.validatedBody?.status === 'default') {
      expectTypeOf(result.error.validatedBody.value).toEqualTypeOf<Problem>();
    }
  });

  it('emits validation events for error bodies', async () => {
    const onValidation = vi.fn();
    const log = { info: vi.fn() };
    await getUser(404, '{"resource":"user"}', {
      responseSchemas,
      onValidation,
      log
    });
    await getUser(400, '{}', { responseSchemas, onValidation, log });

    expect(onValidation).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        schemaKey: 'GET /users/{userId} 404',
        statusCode: 404,
        ok: true,
        issueCount: 0
      })
    );
    expect(onValidation).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        schemaKey: 'GET /users/{userId} 400',
        statusCode: 400,
        ok: false,
        issueCount: 1
      })
    );
    // The core client logs through the same logger, so count only our event.
    expect(
      log.info.mock.calls.filter(
        ([message]) => message === 'openapi:response_validation'
      )
    ).toHaveLength(2);
  });

  it.each([
    [
      'throws',
      (): never => {
        throw new TypeError('boom');
      }
    ],
    ['rejects', () => Promise.reject(new TypeError('boom'))]
  ])(
    'keeps unexpected_status when the schema %s on an error body',
    async (_, validate) => {
      const onValidation = vi.fn();
      const error = await getUser(503, '', {
        responseSchemas: {
          'GET /users/{userId} default': {
            '~standard': { version: 1, vendor: 'test', validate }
          }
        },
        onValidation
      });

      expect(error.statusCode).toBe(503);
      expect(error.bodyIssues).toEqual([{ message: 'schema_validate_threw' }]);
      expect(error).not.toHaveProperty('validatedBody');
      expect(onValidation).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false, issueCount: 1 })
      );
    }
  );

  it('keeps unparameterised error types usable', async () => {
    const error: OpenapiClientError = await getUser(404, '{"resource":"user"}');
    expect(error.kind).toBe('unexpected_status');
    expectTypeOf<
      NonNullable<OpenapiUnexpectedStatusError['validatedBody']>['value']
    >().toEqualTypeOf<unknown>();
  });

  it('types an undocumented default body as unknown', async () => {
    const error = await getUser(503, '{}', {
      responseSchemas: {
        'GET /users/{userId} default': {
          '~standard': {
            version: 1,
            vendor: 'test',
            validate: (value: unknown) => ({ value })
          }
        }
      }
    });

    expect(error.validatedBody?.status).toBe('default');
    if (error.validatedBody?.status === 'default') {
      expectTypeOf(error.validatedBody.value).toEqualTypeOf<unknown>();
    }
    if (error.validatedBody?.status === 200) {
      expectTypeOf(error.validatedBody.value).toEqualTypeOf<User>();
    }
  });

  it('keeps operations without responses assignable to the plain error', async () => {
    const client = clientFor(503, '{}');
    const bare = (): Promise<Result<unknown, OpenapiClientError>> =>
      client.GET('/bare', {});
    const never = (): Promise<Result<unknown, OpenapiClientError>> =>
      client.GET('/never', {});

    expect((await bare()).ok).toBe(false);
    expect((await never()).ok).toBe(false);
  });

  it('keeps every operation error assignable to the plain error', () => {
    expectTypeOf<
      OpenapiClientError<paths['/users/{userId}']['get']>
    >().toExtend<OpenapiClientError>();
    expectTypeOf<
      OpenapiClientError<paths['/jobs']['get']>
    >().toExtend<OpenapiClientError>();
    expectTypeOf<
      OpenapiClientError<paths['/bare']['get']>
    >().toExtend<OpenapiClientError>();
    expectTypeOf<
      OpenapiClientError<paths['/never']['get']>
    >().toExtend<OpenapiClientError>();
  });
});
