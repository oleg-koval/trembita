import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const example = join(root, 'examples/openapi-integration');
const temporary = mkdtempSync(join(tmpdir(), 'trembita-openapi-integration-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
// The consumer installs no tooling: its scripts find the root's binaries here.
const env = {
  ...process.env,
  PATH: `${join(root, 'node_modules/.bin')}${delimiter}${process.env.PATH}`
};
const run = (args, cwd, options = {}) =>
  execFileSync(npm, args, {
    cwd,
    env,
    stdio: 'inherit',
    timeout: 120_000,
    shell: process.platform === 'win32',
    ...options
  });
const pack = (directory) => {
  const [packed] = JSON.parse(
    run(
      ['pack', '--json', '--ignore-scripts', '--pack-destination', temporary],
      directory,
      { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }
    )
  );
  return join(temporary, packed.filename);
};

try {
  run(['run', 'build'], root);
  const tarballs = {
    trembita: pack(root),
    '@trembita/openapi': pack(join(root, 'packages/openapi'))
  };

  const consumer = join(temporary, 'consumer');
  cpSync(example, consumer, {
    recursive: true,
    filter: (source) => !['node_modules', 'dist'].includes(basename(source))
  });
  const manifestPath = join(consumer, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  writeFileSync(
    manifestPath,
    JSON.stringify({
      ...manifest,
      dependencies: Object.fromEntries(
        Object.entries(tarballs).map(([name, path]) => [name, `file:${path}`])
      ),
      devDependencies: {}
    })
  );
  // Unreleased tarballs are versioned 0.0.0-development, which the openapi
  // peer range rejects. --offline proves nothing else is downloaded.
  run(
    [
      'install',
      '--offline',
      '--legacy-peer-deps',
      '--ignore-scripts',
      '--no-fund',
      '--no-audit'
    ],
    consumer
  );

  const committed = readFileSync(join(consumer, 'src/paths.ts'), 'utf8');
  run(['run', 'generate'], consumer);
  assert.equal(
    readFileSync(join(consumer, 'src/paths.ts'), 'utf8'),
    committed,
    'src/paths.ts is stale: run `npm run generate` in the example'
  );

  const typeRoots = join(root, 'node_modules/@types');
  run(['run', 'typecheck', '--', '--typeRoots', typeRoots], consumer);
  run(['run', 'build', '--', '--typeRoots', typeRoots], consumer);
  run(['run', 'start'], consumer);
  console.log(
    'openapi integration: generated types, typecheck, build, start OK'
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
