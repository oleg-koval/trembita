import { describe, expect, expectTypeOf, it } from 'vitest';

import type { paths } from '../fixtures/mini-api.paths.js';
import {
  openapiOperationKey,
  openapiResponseSchemaKey,
  type OpenapiOperationKey,
  type OpenapiPolicyMap,
  type OpenapiResponseSchemaKey,
  type OpenapiResponseSchemaMap
} from '../src/client.js';

// Path items deliberately omit the methods they do not serve.
type HandPaths = {
  '/a': {
    get: { responses: { 200: unknown; 404: unknown } };
  };
  '/b': {
    post: { responses: { 201: unknown } };
  };
  '/c': {
    get: { responses: { 204: unknown } };
  };
};

const schema = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value: unknown) => ({ value })
  }
} as const;

describe('typed key helpers', () => {
  it('accepts valid calls on a hand-written paths type', () => {
    const getA = openapiOperationKey<HandPaths>('GET', '/a');
    const postB = openapiOperationKey<HandPaths>('POST', '/b');
    const getA404 = openapiResponseSchemaKey<HandPaths>('GET', '/a', 404);
    const postBDefault = openapiResponseSchemaKey<HandPaths>(
      'POST',
      '/b',
      'default'
    );

    expectTypeOf(getA).toEqualTypeOf<OpenapiOperationKey<HandPaths>>();
    expectTypeOf(getA404).toEqualTypeOf<OpenapiResponseSchemaKey<HandPaths>>();
    expect([getA, postB, getA404, postBDefault]).toEqual([
      'GET /a',
      'POST /b',
      'GET /a 404',
      'POST /b default'
    ]);
  });

  it('accepts valid calls on generated paths', () => {
    const getUser = openapiOperationKey<paths>('GET', '/users/{userId}');
    const getUser200 = openapiResponseSchemaKey<paths>(
      'GET',
      '/users/{userId}',
      200
    );

    expect(getUser).toBe('GET /users/{userId}');
    expect(getUser200).toBe('GET /users/{userId} 200');
  });

  it('rejects invalid calls on a hand-written paths type', () => {
    // @ts-expect-error -- /a has no POST
    openapiOperationKey<HandPaths>('POST', '/a');
    // @ts-expect-error -- unknown path
    openapiOperationKey<HandPaths>('GET', '/missing');
    // @ts-expect-error -- /a has no POST
    openapiResponseSchemaKey<HandPaths>('POST', '/a', 200);
    // @ts-expect-error -- unknown path
    openapiResponseSchemaKey<HandPaths>('GET', '/missing', 200);
    // @ts-expect-error -- 201 belongs to POST /b only
    openapiResponseSchemaKey<HandPaths>('GET', '/a', 201);
    // @ts-expect-error -- 204 belongs to GET /c only
    openapiResponseSchemaKey<HandPaths>('GET', '/a', 204);
  });

  it('rejects invalid calls on generated paths', () => {
    // @ts-expect-error -- generated `post?: never` is not an operation
    openapiOperationKey<paths>('POST', '/users/{userId}');
    // @ts-expect-error -- unknown path
    openapiOperationKey<paths>('GET', '/missing');
    // @ts-expect-error -- generated `post?: never` is not an operation
    openapiResponseSchemaKey<paths>('POST', '/users/{userId}', 200);
    // @ts-expect-error -- undeclared status
    openapiResponseSchemaKey<paths>('GET', '/users/{userId}', 404);
  });

  it('works as computed and manual policy and schema keys', () => {
    const getUser = openapiOperationKey<paths>('GET', '/users/{userId}');
    const getUser200 = openapiResponseSchemaKey<paths>(
      'GET',
      '/users/{userId}',
      200
    );
    const computedPolicies: OpenapiPolicyMap<paths> = {
      [getUser]: { timeoutMs: 500 }
    };
    const computedSchemas: OpenapiResponseSchemaMap<paths> = {
      [getUser200]: schema
    };
    const manualPolicies: OpenapiPolicyMap<paths> = {
      'GET /users/{userId}': { timeoutMs: 500 }
    };
    const manualSchemas: OpenapiResponseSchemaMap<paths> = {
      'GET /users/{userId} 200': schema
    };

    expect(computedPolicies).toEqual(manualPolicies);
    expect(computedSchemas).toEqual(manualSchemas);
  });

  it('keeps the literal return type with explicit type arguments', () => {
    const operation = openapiOperationKey<paths, 'GET', '/users/{userId}'>(
      'GET',
      '/users/{userId}'
    );
    const response = openapiResponseSchemaKey<
      paths,
      'GET',
      '/users/{userId}',
      200
    >('GET', '/users/{userId}', 200);
    const methodOnly = openapiOperationKey<HandPaths, 'POST'>('POST', '/b');

    expectTypeOf(operation).toEqualTypeOf<'GET /users/{userId}'>();
    expectTypeOf(response).toEqualTypeOf<'GET /users/{userId} 200'>();
    expectTypeOf(methodOnly).toEqualTypeOf<'POST /b'>();
  });
});
