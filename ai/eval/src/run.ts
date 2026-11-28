/**
 * Classifier evaluation harness.
 *
 * Runs the configured classifier against the labelled dataset and reports
 * precision, recall, false-block/false-allow rates, uncertain rate, latency and
 * LLM usage. It never invents results: everything printed is measured from this
 * run.
 *
 * Usage:
 *   pnpm --filter @focusguard/ai-eval start        # report only
 *   pnpm --filter @focusguard/ai-eval run gate      # exit 1 if provisional thresholds fail
 *
 * The thresholds below are PROVISIONAL engineering guardrails, not a product
 * requirement. They must be agreed before the pilot (see docs/decisions).
 */
// Import the COMPILED provider: the source uses Nest decorators, which a plain
// TS runner cannot transform. `pnpm --filter @focusguard/backend build` must run
// first (the package scripts below do this).
import { HeuristicClassifierProvider } from '../../../apps/backend/dist/modules/classification/providers/heuristic.provider.js';
import type { ClassifierInput } from '../../../apps/backend/dist/modules/classification/providers/classifier-provider.interface.js';
import { EVAL_CASES } from './dataset';

const MIN_CONFIDENCE = Number(process.env.CLASSIFIER_MIN_CONFIDENCE ?? 0.6);
const GATE = process.argv.includes('--gate');
const MAX_FALSE_BLOCK_RATE = Number(process.env.EVAL_MAX_FALSE_BLOCK_RATE ?? 0.25);
const MAX_FALSE_ALLOW_RATE = Number(process.env.EVAL_MAX_FALSE_ALLOW_RATE ?? 0.35);
const MIN_PRECISION = Number(process.env.EVAL_MIN_PRECISION ?? 0.7);

type Outcome = {
  id: string;
  expected: 'allow' | 'block';
  observed: 'allow' | 'block' | 'uncertain';
  confidence: number;
  latencyMs: number;
  reason: string;
  note: string;
};

async function main(): Promise<void> {
  const provider = new HeuristicClassifierProvider({} as never);

  const outcomes: Outcome[] = [];
  for (const testCase of EVAL_CASES) {
    const input: ClassifierInput = {
      goal: testCase.goal,
      page: testCase.page,
      model: provider.modelVersion,
    };
    const startedAt = performance.now();
    const result = await provider.classify(input);
    const latencyMs = performance.now() - startedAt;
    const observed =
      result.output.confidence < MIN_CONFIDENCE
        ? 'uncertain'
        : result.output.decision === 'block'
          ? 'block'
          : 'allow';
    outcomes.push({
      id: testCase.id,
      expected: testCase.expected,
      observed,
      confidence: result.output.confidence,
      latencyMs,
      reason: result.output.reason,
      note: testCase.note,
    });
  }

  // Enforcement treats uncertain as allowed, so it counts as a false allow for
  // a page that should be blocked, and as a correct allow for a page that
  // should be allowed (with a prompt shown to the user).
  let trueBlock = 0;
  let falseBlock = 0;
  let trueAllow = 0;
  let falseAllow = 0;
  let uncertain = 0;

  for (const outcome of outcomes) {
    if (outcome.observed === 'uncertain') uncertain += 1;
    if (outcome.expected === 'block') {
      if (outcome.observed === 'block') trueBlock += 1;
      else falseAllow += 1;
    } else if (outcome.observed === 'block') {
      falseBlock += 1;
    } else {
      trueAllow += 1;
    }
  }

  const total = outcomes.length;
  const precision = trueBlock + falseBlock === 0 ? 0 : trueBlock / (trueBlock + falseBlock);
  const recall = trueBlock + falseAllow === 0 ? 0 : trueBlock / (trueBlock + falseAllow);
  const falseBlockRate = trueAllow + falseBlock === 0 ? 0 : falseBlock / (trueAllow + falseBlock);
  const falseAllowRate = trueBlock + falseAllow === 0 ? 0 : falseAllow / (trueBlock + falseAllow);
  const uncertainRate = uncertain / total;
  const avgLatencyMs = outcomes.reduce((sum, o) => sum + o.latencyMs, 0) / total;

  console.log('FocusGuard classifier evaluation');
  console.log(`provider: ${provider.name} (${provider.modelVersion}) · usesLlm=${provider.usesLlm}`);
  console.log(`cases: ${total} · minConfidence: ${MIN_CONFIDENCE}\n`);

  console.log('id'.padEnd(30), 'expected'.padEnd(9), 'observed'.padEnd(10), 'conf');
  for (const outcome of outcomes) {
    const flag = outcome.expected === outcome.observed ? ' ' : outcome.expected === 'block' && outcome.observed === 'uncertain' ? '?' : '!';
    console.log(
      `${flag}${outcome.id}`.padEnd(30),
      outcome.expected.padEnd(9),
      outcome.observed.padEnd(10),
      outcome.confidence.toFixed(2),
    );
  }

  console.log('\nMetrics');
  console.log(`precision:            ${precision.toFixed(3)}`);
  console.log(`recall:               ${recall.toFixed(3)}`);
  console.log(`false-block rate:     ${falseBlockRate.toFixed(3)}  (${falseBlock}/${trueAllow + falseBlock} allows blocked)`);
  console.log(`false-allow rate:     ${falseAllowRate.toFixed(3)}  (${falseAllow}/${trueBlock + falseAllow} blocks allowed)`);
  console.log(`uncertain rate:       ${uncertainRate.toFixed(3)}`);
  console.log(`avg decision latency: ${avgLatencyMs.toFixed(2)} ms`);
  console.log(`LLM call share:       ${provider.usesLlm ? '100%' : '0%'}`);
  console.log(`cost per decision:    ${provider.usesLlm ? 'measured from provider usage (see backend)' : '$0.00 (non-LLM fallback)'}`);

  const mismatches = outcomes.filter((o) => o.expected !== o.observed);
  if (mismatches.length > 0) {
    console.log('\nMismatches (stored for regression review)');
    for (const mismatch of mismatches) {
      console.log(`- ${mismatch.id}: expected ${mismatch.expected}, got ${mismatch.observed} — ${mismatch.reason}`);
    }
  }

  const failures: string[] = [];
  if (precision < MIN_PRECISION) failures.push(`precision ${precision.toFixed(3)} < ${MIN_PRECISION}`);
  if (falseBlockRate > MAX_FALSE_BLOCK_RATE) failures.push(`false-block rate ${falseBlockRate.toFixed(3)} > ${MAX_FALSE_BLOCK_RATE}`);
  if (falseAllowRate > MAX_FALSE_ALLOW_RATE) failures.push(`false-allow rate ${falseAllowRate.toFixed(3)} > ${MAX_FALSE_ALLOW_RATE}`);

  if (failures.length > 0) {
    console.log('\nProvisional gate: NOT PASSED');
    for (const failure of failures) console.log(`  - ${failure}`);
    if (GATE) process.exitCode = 1;
  } else {
    console.log('\nProvisional gate: passed');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
