/**
 * `npm audit` with a narrow exception list.
 *
 * `@semantic-release/npm` depends on the npm CLI, which ships its own bundled
 * dependencies. Overrides cannot reach those copies and promzard has no patched
 * release, so plain `npm audit` cannot pass. Only the advisories listed here are
 * accepted, and only inside npm's bundle: the same advisory anywhere else, or any
 * new advisory, still fails. Delete entries once a fixed npm release is installed.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const NPM_BUNDLE = 'node_modules/npm/node_modules/';

export const ACCEPTED_IN_NPM_BUNDLE = {
  glob: ['GHSA-3g3m-2fjr-6pw4', 'GHSA-qxr8-q827-836c', 'GHSA-ph72-6qx5-m2gq'],
  minimatch: ['GHSA-g3hv-75wg-m249', 'GHSA-c859-jr93-m5j4'],
  'postcss-selector-parser': ['GHSA-67xj-gfww-g738'],
  promzard: ['GHSA-fc4x-77cm-c82f'],
  tar: [
    'GHSA-25mm-r35j-6hgm',
    'GHSA-mhqm-9wj8-w7r4',
    'GHSA-jmj2-9c5q-vw73',
    'GHSA-hqgx-p3r3-2cfg',
    'GHSA-gvrf-jx37-rjv5',
    'GHSA-6wwr-g865-f46r',
    'GHSA-4pf9-5fpx-xmr6',
    'GHSA-3wwj-8j6r-q339',
    'GHSA-98v3-7xjr-fg83',
    'GHSA-wpwg-r92p-fjjh',
    'GHSA-rgjp-p5j7-w36x',
    'GHSA-qv2w-fc3h-pm27',
    'GHSA-p96f-8xj2-g85p',
    'GHSA-mpg7-vg3p-wc3m',
    'GHSA-ffhw-4r4q-5cwv',
    'GHSA-7c32-79xj-j3jp',
    'GHSA-72fp-85cc-g945',
    'GHSA-ph3c-p786-j4rp',
    'GHSA-xm6h-2993-3ch9',
    'GHSA-9hmx-4f52-v64x',
    'GHSA-5qxq-cgm8-6j7r',
    'GHSA-343g-5v7x-x325',
    'GHSA-9239-v992-p74f',
    'GHSA-hjrx-998g-jwmr',
    'GHSA-9pfw-68pj-348w',
    'GHSA-2h56-6pjq-xv8m',
    'GHSA-5vw7-xqq4-x9hg',
    'GHSA-5mp5-f8vr-fwgg',
    'GHSA-qm2x-gh7j-rqqf',
    'GHSA-8282-h5g3-523j',
    'GHSA-844h-fxvq-x544',
    'GHSA-p4w4-63wp-74wq',
    'GHSA-fv35-hr65-fh5c',
    'GHSA-q375-c72j-q2hj'
  ]
};

/** Splits the advisories in an `npm audit --json` report into accepted and rejected. */
export function evaluateAudit(report) {
  // A registry error also yields JSON; without this check it would look clean.
  if (report?.auditReportVersion !== 2 || !report.vulnerabilities) {
    throw new Error('npm audit did not return a usable report');
  }
  const accepted = [];
  const rejected = [];
  for (const { name, nodes, via } of Object.values(report.vulnerabilities)) {
    for (const cause of via) {
      // A string names another entry in this report, which is judged itself.
      if (typeof cause === 'string') {
        if (!Object.hasOwn(report.vulnerabilities, cause)) {
          throw new Error(`npm audit report has no entry for ${cause}`);
        }
        continue;
      }
      const id = String(cause.url).split('/').pop();
      const ok =
        nodes.length > 0 &&
        nodes.every((node) => node.startsWith(NPM_BUNDLE)) &&
        Object.hasOwn(ACCEPTED_IN_NPM_BUNDLE, name) &&
        ACCEPTED_IN_NPM_BUNDLE[name].includes(id);
      (ok ? accepted : rejected).push({
        id,
        name,
        severity: cause.severity,
        title: cause.title,
        nodes
      });
    }
  }
  return { accepted, rejected };
}

function main() {
  const { stdout, stderr, error } = spawnSync('npm', ['audit', '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32'
  });
  if (error) throw error;
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new Error(`npm audit did not return JSON: ${stderr}`);
  }
  if (report.error) {
    throw new Error(`npm audit failed: ${JSON.stringify(report.error)}`);
  }

  const { accepted, rejected } = evaluateAudit(report);
  for (const { id, name, severity, title, nodes } of rejected) {
    console.error(
      `${severity} ${name}: ${title}\n  https://github.com/advisories/${id}\n  ${nodes.join(', ')}`
    );
  }

  const seen = new Set(accepted.map(({ id }) => id));
  const stale = Object.values(ACCEPTED_IN_NPM_BUNDLE)
    .flat()
    .filter((id) => !seen.has(id));
  if (stale.length > 0) {
    console.warn(`Exceptions no longer needed: ${stale.join(', ')}`);
  }

  console.log(
    `npm audit: ${rejected.length} blocking, ${accepted.length} accepted inside the npm CLI bundle`
  );
  if (rejected.length > 0) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
