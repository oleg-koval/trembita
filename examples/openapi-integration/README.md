# OpenAPI integration example

A standalone consumer of `trembita` and `@trembita/openapi`. It starts a local
`node:http` fixture server on a free port, calls it, and exits non-zero if any
call takes the wrong branch.

Copy this directory anywhere, then:

```sh
npm install
npm run typecheck
npm run build
npm start
```

## Which package does what

- `trembita` is the client: `createTrembita`, `request`, `Result`, timeouts and
  Standard Schema validation. It is all you need if you write paths yourself.
- `@trembita/openapi` is optional. It adds `requestOpenapiPath` (expand a path
  template, then request) and `createOpenapiClient` (typed against `paths`).

## Files

| File                   | Contents                                                |
| ---------------------- | ------------------------------------------------------- |
| `openapi.yaml`         | The API contract.                                       |
| `src/paths.ts`         | Generated from the contract. Run `npm run generate`.    |
| `src/userSchema.ts`    | Hand-written Standard Schema v1 validator.              |
| `src/fixtureServer.ts` | Local server with one user id per failure mode.         |
| `src/main.ts`          | The calls and an exhaustive `switch` over `error.kind`. |

Generated types describe what the contract promises, not what the server sends.
Validate the response body when that difference matters.

In this repository, `npm run verify:openapi-integration` runs the example
against tarballs packed from the current source.
