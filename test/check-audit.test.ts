import { describe, expect, it } from 'vitest';

type Finding = { readonly id: string; readonly name: string };
type AuditModule = {
  readonly evaluateAudit: (report: unknown) => {
    readonly accepted: readonly Finding[];
    readonly rejected: readonly Finding[];
  };
};

const { evaluateAudit } = (await import(
  new URL('../scripts/check-audit.mjs', import.meta.url).href
)) as AuditModule;

const PROMZARD = 'GHSA-fc4x-77cm-c82f';
const BUNDLED = 'node_modules/npm/node_modules/promzard';

const report = (id: string, nodes: readonly string[], name = 'promzard') => ({
  auditReportVersion: 2,
  vulnerabilities: {
    [name]: {
      name,
      nodes,
      via: [{ url: `https://github.com/advisories/${id}`, severity: 'high' }]
    }
  }
});

describe('check-audit', () => {
  it('accepts a listed advisory inside the npm bundle', () => {
    const result = evaluateAudit(report(PROMZARD, [BUNDLED]));
    expect(result.rejected).toEqual([]);
    expect(result.accepted).toHaveLength(1);
  });

  it('rejects a listed advisory that also exists outside the bundle', () => {
    const nodes = [BUNDLED, 'node_modules/promzard'];
    expect(evaluateAudit(report(PROMZARD, nodes)).rejected).toHaveLength(1);
  });

  it('rejects an unlisted advisory inside the bundle', () => {
    const result = evaluateAudit(report('GHSA-new', [BUNDLED]));
    expect(result.rejected).toHaveLength(1);
  });

  it('rejects a listed advisory reported for a different package', () => {
    const nodes = ['node_modules/npm/node_modules/other'];
    const result = evaluateAudit(report(PROMZARD, nodes, 'other'));
    expect(result.rejected).toHaveLength(1);
  });

  it('throws on an unusable report instead of passing', () => {
    expect(() => evaluateAudit({ error: { code: 'E503' } })).toThrow();
    expect(() =>
      evaluateAudit({
        auditReportVersion: 2,
        vulnerabilities: { a: { name: 'a', nodes: ['x'], via: ['missing'] } }
      })
    ).toThrow();
  });
});
