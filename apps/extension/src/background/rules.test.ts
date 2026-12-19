import { TEST_BREAK, buildTestPolicy } from '@focusguard/test-fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeChrome } from '../test-support/fake-chrome';

/** Declarative Net Request rule installation: no unprotected gap, no duplicate ids, no needless churn. */

let fake: ReturnType<typeof makeChrome>;
let installRules: typeof import('./rules').installRules;

beforeAll(async () => {
  fake = makeChrome();
  vi.stubGlobal('chrome', fake.api);
  ({ installRules } = await import('./rules'));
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
