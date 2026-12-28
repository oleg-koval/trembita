import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

type NotesModule = {
  readonly generateNotes: (
    config: { readonly preset: string },
    context: object
  ) => Promise<string>;
};

// A variable keeps tsc from resolving this untyped transitive dependency.
const GENERATOR = '@semantic-release/release-notes-generator';

// Only the release job renders notes, so an incompatible preset upgrade would
// otherwise pass CI and first fail while publishing from `main`.
it('renders release notes with the installed changelog preset', async () => {
  const { generateNotes } = (await import(GENERATOR)) as NotesModule;

  const notes = await generateNotes(
    { preset: 'conventionalcommits' },
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      commits: [{ hash: 'a'.repeat(40), message: 'feat: add widgets' }],
      lastRelease: { gitTag: 'v1.0.0' },
      nextRelease: { version: '1.1.0', gitTag: 'v1.1.0' },
      options: { repositoryUrl: 'https://github.com/oleg-koval/trembita' }
    }
  );

  expect(notes).toContain('### Features');
  expect(notes).toContain('add widgets');
}, 30_000);
