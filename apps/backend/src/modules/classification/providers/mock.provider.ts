import { Injectable } from '@nestjs/common';
import type { ClassifierCategory } from '@focusguard/contracts';
import type { ClassifierInput, ClassifierProvider, ClassifierResult } from './classifier-provider.interface';

/**
 * Deterministic provider used only by automated tests and local fixtures.
 * It never runs in production (config validation allows it, but the docs and
 * health endpoint make the active provider explicit).
 *
 * Rules: a page whose title contains "ALLOW" or whose host is a trusted docs
 * host is allowed; a title containing "BLOCK" is blocked; everything else is
 * low confidence so tests can exercise the uncertainty path.
 */
@Injectable()
export class MockClassifierProvider implements ClassifierProvider {
  readonly name = 'mock' as const;
  readonly usesLlm = false;
  readonly modelVersion = 'mock-v1';

  async classify(input: ClassifierInput): Promise<ClassifierResult> {
    const title = (input.page.title ?? '').toUpperCase();
    if (title.includes('ALLOW')) {
      return this.result('allow', 'educational', 0.97, 'Mock: title requested allow.');
    }
    if (title.includes('BLOCK')) {
      return this.result('block', 'entertainment', 0.95, 'Mock: title requested block.');
    }
    if (input.page.host.endsWith('docs.python.org') || input.page.host.endsWith('stackoverflow.com')) {
      return this.result('allow', 'educational', 0.93, 'Mock: trusted documentation host.');
    }
    return this.result('block', 'other', 0.3, 'Mock: not enough signal.');
  }

  private result(
    decision: 'allow' | 'block',
    category: ClassifierCategory,
    confidence: number,
    reason: string,
  ): ClassifierResult {
    return {
      output: { decision, category, confidence, reason, modelVersion: this.modelVersion },
      usage: { promptTokens: 0, completionTokens: 0, costUsd: 0 },
    };
  }
}
