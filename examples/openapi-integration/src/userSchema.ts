import type { StandardSchemaV1 } from 'trembita';

import type { paths } from './paths.js';

export type User =
  paths['/users/{userId}']['get']['responses'][200]['content']['application/json'];

const isUser = (value: unknown): value is User =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  'name' in value &&
  typeof value.name === 'string';

/** Hand-written Standard Schema v1. Zod, Valibot or ArkType schemas fit too. */
export const userSchema: StandardSchemaV1<User> = {
  '~standard': {
    version: 1,
    vendor: 'example',
    validate: (value) =>
      isUser(value) ? { value } : { issues: [{ message: 'not a User' }] }
  }
};
