import { describe, expect, it } from 'vitest';
import { evaluateActivity } from './index';
import { POLICY_VECTORS, buildTestPolicy, TEST_NOW } from '@focusguard/test-fixtures';

describe('policy engine conformance vectors', () => {
  for (const vector of POLICY_VECTORS) {
    it(`${vector.name}: ${vector.description}`, () => {
      const decision = evaluateActivity(vector.policy, new Date(vector.now), vector.activity);
      expect(decision.decision).toBe(vector.expected.decision);
      expect(decision.reasonCode).toBe(vector.expected.reasonCode);
      if (vector.expected.ruleId) expect(decision.ruleId).toBe(vector.expected.ruleId);
    });
  }
});

describe('policy engine invariants', () => {
  it('is deterministic for identical inputs', () => {
    const policy = buildTestPolicy();
    const activity = { url: 'https://example.com/x' };
    const a = evaluateActivity(policy, TEST_NOW, activity);
    const b = evaluateActivity(policy, TEST_NOW, activity);
    expect(a).toEqual(b);
  });

  it('never blocks when the classifier is unavailable', () => {
    const policy = buildTestPolicy();
    for (const url of ['https://example.com', 'https://news.ycombinator.com/item?id=1']) {
      const decision = evaluateActivity(policy, TEST_NOW, { url, classification: null });
      expect(decision.decision).not.toBe('block');
    }
  });

  it('always blocks manual rules regardless of classification confidence', () => {
    const policy = buildTestPolicy();
    for (const confidence of [0, 0.1, 0.5, 0.99, 1]) {
      const decision = evaluateActivity(policy, TEST_NOW, {
        url: 'https://instagram.com/',
        classification: { decision: 'allow', confidence, category: 'educational', source: 'llm', modelVersion: 'x' },
      });
      expect(decision.decision).toBe('block');
      expect(decision.reasonCode).toBe('manual_block');
    }
  });

  it('does not depend on the AI for essential browser pages', () => {
    const policy = buildTestPolicy({ manualRules: [{ ...buildTestPolicy().manualRules[0]!, domains: ['chrome'] }] });
    expect(evaluateActivity(policy, TEST_NOW, { url: 'chrome://extensions' }).reasonCode).toBe('essential');
  });
});
