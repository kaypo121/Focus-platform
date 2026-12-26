import { TEST_BREAK, buildTestPolicy } from '@focusguard/test-fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeChrome } from '../test-support/fake-chrome';

/** Declarative Net Request rule installation: no unprotected gap, no duplicate ids, no needless churn. */

let fake: ReturnType<typeof makeChrome>;
let installRules: typeof import('./rules').installRules;
let buildRulesForPolicy: typeof import('./rules').buildRulesForPolicy;
let rulesCoverPolicy: typeof import('./rules').rulesCoverPolicy;

beforeAll(async () => {
  fake = makeChrome();
  vi.stubGlobal('chrome', fake.api);
  ({ installRules, buildRulesForPolicy, rulesCoverPolicy } = await import('./rules'));
});

afterAll(() => vi.unstubAllGlobals());

beforeEach(() => {
  fake.rules.length = 0;
  fake.updates.length = 0;
});

const manual = (value: string) => ({
  id: crypto.randomUUID(),
  kind: 'domain' as const,
  value,
  domains: [value],
  label: value,
});

describe('installRules', () => {
  it('installs one rule per blocked domain', async () => {
    const count = await installRules(buildTestPolicy({ manualRules: [manual('a.test'), manual('b.test')] }));
    expect(count).toBe(2);
    expect(fake.rules).toHaveLength(2);
  });

  it('replaces the set in a single update, so blocking is never off in between', async () => {
    await installRules(buildTestPolicy({ manualRules: [manual('a.test')] }));
    fake.updates.length = 0;
    await installRules(buildTestPolicy({ manualRules: [manual('a.test'), manual('b.test')] }));
    expect(fake.updates).toHaveLength(1);
    expect(fake.updates[0]!.addRules).toHaveLength(2);
    expect(fake.rules).toHaveLength(2);
  });

  it('leaves identical rules alone, which is what every page load asks for', async () => {
    const policy = buildTestPolicy({ manualRules: [manual('a.test')] });
    await installRules(policy);
    fake.updates.length = 0;
    expect(await installRules(policy)).toBe(1);
    expect(await installRules(policy)).toBe(1);
    expect(fake.updates).toHaveLength(0);
  });

  it('survives two overlapping installs without a duplicate-id error', async () => {
    const policy = buildTestPolicy({ manualRules: [manual('a.test'), manual('b.test')] });
    await expect(Promise.all([installRules(policy), installRules(policy)])).resolves.toEqual([2, 2]);
    expect(fake.rules).toHaveLength(2);
  });

  it('is not affected by planned breaks: the worker decides when to install', async () => {
    const policy = buildTestPolicy({ manualRules: [manual('a.test')], breaks: [TEST_BREAK] });
    expect(await installRules(policy)).toBe(1);
  });
});

describe('rule conditions', () => {
  it('blocks both top-level navigations and sub-frames', () => {
    const rules = buildRulesForPolicy(buildTestPolicy({ manualRules: [manual('a.test')] }));
    expect(rules).toHaveLength(1);
    expect(rules[0]!.condition.resourceTypes).toEqual(['main_frame', 'sub_frame']);
  });

  it('anchors plain domains and treats wildcard rules as subdomains only', () => {
    const rules = buildRulesForPolicy(
      buildTestPolicy({ manualRules: [manual('a.test'), manual('*.b.test')] }),
    );
    expect(rules[0]!.condition.urlFilter).toBe('||a.test^');
    expect(rules[1]!.condition.regexFilter).toBe(
      '^https?://([^/]+\\.)+b\\.test(:\\d+)?([/?#]|$)',
    );
    expect(rules[1]!.condition.urlFilter).toBeUndefined();
  });

  it('reports truncation instead of silently degrading only at zero rules', () => {
    const policy = buildTestPolicy({ manualRules: [manual('a.test'), manual('b.test')] });
    expect(rulesCoverPolicy(policy, 2)).toEqual({ ok: true });
    expect(rulesCoverPolicy(policy, 1)).toEqual({ ok: false, reason: 'rules_truncated' });
    expect(rulesCoverPolicy(policy, 0)).toEqual({ ok: false, reason: 'rules_missing' });
  });
});
