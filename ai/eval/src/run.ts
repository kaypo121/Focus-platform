/**
 * Classifier evaluation harness.
 *
 * Runs the labelled dataset against a selected provider and reports precision,
 * recall, false-block/false-allow rates, uncertain rate, latency and LLM usage.
 * It never invents results: everything printed is measured from this run.
 *
 * Usage:
 *   pnpm --filter @focusguard/ai-eval start                         # heuristic report
 *   pnpm --filter @focusguard/ai-eval exec tsx src/run.ts \
 *     --provider ollama --dataset regression                       # live Ollama report
 *   pnpm --filter @focusguard/ai-eval exec tsx src/run.ts \
 *     --provider ollama --dataset destination                      # search-destination cases
 *   pnpm --filter @focusguard/ai-eval gate                         # provisional gate
 *
 * Provider selection here is only for evaluation; it does not change production
 * provider selection in classification.module.ts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ClassifierOutput } from '@focusguard/contracts';
import { HeuristicClassifierProvider } from '../../../apps/backend/dist/modules/classification/providers/heuristic.provider.js';
import { OllamaClassifierProvider } from '../../../apps/backend/dist/modules/classification/providers/ollama.provider.js';
import { hasSufficientPageEvidence } from '../../../apps/backend/dist/modules/classification/signal-sufficiency.js';
import type {
  ClassifierInput,
  ClassifierProvider,
  ClassifierUsage,
} from '../../../apps/backend/dist/modules/classification/providers/classifier-provider.interface.js';
import { DESTINATION_CASES, EVAL_CASES, REGRESSION_CASES, type EvalCase } from './dataset';

const MIN_CONFIDENCE = Number(process.env.CLASSIFIER_MIN_CONFIDENCE ?? 0.6);
const GATE = process.argv.includes('--gate');
const MAX_FALSE_BLOCK_RATE = Number(process.env.EVAL_MAX_FALSE_BLOCK_RATE ?? 0.25);
const MAX_FALSE_ALLOW_RATE = Number(process.env.EVAL_MAX_FALSE_ALLOW_RATE ?? 0.35);
const MIN_PRECISION = Number(process.env.EVAL_MIN_PRECISION ?? 0.7);
const TIMEOUT_MS = Number(process.env.EVAL_TIMEOUT_MS ?? 30_000);

type ProviderName = 'heuristic' | 'ollama';
type DatasetName = 'default' | 'regression' | 'destination';
type Observed = 'allow' | 'block' | 'uncertain' | 'error';

type Outcome = {
  id: string;
  group: string;
  goalKey: string;
  category: string;
  expected: EvalCase['expected'];
  observed: Observed;
  confidence: number;
  latencyMs: number;
  raw: ClassifierOutput | null;
  reason: string;
  note: string;
  errorName: string | null;
  errorMessage: string | null;
  usage: ClassifierUsage | null;
  /** True when the deterministic signal guard skipped the provider entirely. */
  guardSkipped: boolean;
};

type Metrics = {
  n: number;
  accuracy: number;
  precision: number;
  recall: number;
  falseBlockRate: number;
  falseAllowRate: number;
  uncertainRate: number;
  avgLatencyMs: number;
  counts: { trueBlock: number; falseBlock: number; trueAllow: number; falseAllow: number; uncertain: number };
};

function option(name: string, fallback: string): string {
  const prefixed = `--${name}=`;
  const prefixedArg = process.argv.find((arg) => arg.startsWith(prefixed));
  if (prefixedArg) return prefixedArg.slice(prefixed.length);
  const flag = `--${name}`;
  const index = process.argv.indexOf(flag);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith('--') ? value : fallback;
}

const PROVIDER = option('provider', 'heuristic') as ProviderName;
const DATASET = option('dataset', 'default') as DatasetName;

if (PROVIDER !== 'heuristic' && PROVIDER !== 'ollama') {
  throw new Error(`Unknown evaluation provider: ${PROVIDER}. Use 'heuristic' or 'ollama'.`);
}
if (DATASET !== 'default' && DATASET !== 'regression' && DATASET !== 'destination') {
  throw new Error(`Unknown evaluation dataset: ${DATASET}. Use 'default', 'regression' or 'destination'.`);
}

const here = dirname(fileURLToPath(import.meta.url));
const ENV_FILES = [
  resolve(here, '../../../apps/backend/.env'),
  resolve(here, '../../../.env'),
];

/** Mirrors backend env precedence: platform, backend .env, then root .env. */
function envValue(key: string): string | undefined {
  if (process.env[key] !== undefined) return process.env[key];
  for (const file of ENV_FILES) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (!match || match[1] !== key) continue;
      const value = (match[2] ?? '').trim();
      const quote = value[0];
      if ((quote === '"' || quote === "'") && value.endsWith(quote)) return value.slice(1, -1);
      return value;
    }
  }
  return undefined;
}

function createProvider(): ClassifierProvider {
  if (PROVIDER === 'ollama') {
    return new OllamaClassifierProvider({
      OLLAMA_BASE_URL: envValue('OLLAMA_BASE_URL') ?? 'http://localhost:11434',
      OLLAMA_MODEL: envValue('OLLAMA_MODEL') ?? 'llama3.2',
      OLLAMA_KEEP_ALIVE: envValue('OLLAMA_KEEP_ALIVE') ?? '30m',
    } as never);
  }
  return new HeuristicClassifierProvider({} as never);
}

async function main(): Promise<void> {
  const provider = createProvider();
  const cases =
    DATASET === 'regression'
      ? REGRESSION_CASES
      : DATASET === 'destination'
        ? DESTINATION_CASES
        : EVAL_CASES;
  const outcomes: Outcome[] = [];

  for (const testCase of cases) {
    const input: ClassifierInput = {
      goal: testCase.goal,
      page: testCase.page,
      model: provider.modelVersion,
    };
    const startedAt = performance.now();

    // The backend runs this guard before any provider request. Applying it here
    // keeps insufficient-signal cases representative of the real pipeline.
    if (!hasSufficientPageEvidence(testCase.page)) {
      outcomes.push({
        id: testCase.id,
        group: testCase.group ?? 'legacy',
        goalKey: testCase.goalKey ?? '-',
        category: testCase.category ?? 'legacy',
        expected: testCase.expected,
        observed: 'uncertain',
        confidence: 0,
        latencyMs: performance.now() - startedAt,
        raw: null,
        reason: 'Deterministic signal guard: insufficient page evidence',
        note: testCase.note,
        errorName: null,
        errorMessage: null,
        usage: null,
        guardSkipped: true,
      });
      continue;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const result = await provider.classify(input, controller.signal);
      const output = result.output;
      const observed: Observed =
        output.confidence < MIN_CONFIDENCE ? 'uncertain' : output.decision === 'block' ? 'block' : 'allow';
      outcomes.push({
        id: testCase.id,
        group: testCase.group ?? 'legacy',
        goalKey: testCase.goalKey ?? '-',
        category: testCase.category ?? 'legacy',
        expected: testCase.expected,
        observed,
        confidence: output.confidence,
        latencyMs: performance.now() - startedAt,
        raw: output,
        reason: output.reason,
        note: testCase.note,
        errorName: null,
        errorMessage: null,
        usage: result.usage,
        guardSkipped: false,
      });
    } catch (error) {
      outcomes.push({
        id: testCase.id,
        group: testCase.group ?? 'legacy',
        goalKey: testCase.goalKey ?? '-',
        category: testCase.category ?? 'legacy',
        expected: testCase.expected,
        observed: 'error',
        confidence: 0,
        latencyMs: performance.now() - startedAt,
        raw: null,
        reason: '',
        note: testCase.note,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorMessage: error instanceof Error ? error.message : String(error),
        usage: null,
        guardSkipped: false,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  const metrics = calculateMetrics(outcomes);
  const providerErrors = outcomes.filter((outcome) => outcome.observed === 'error');
  const uncertainExpected = outcomes.filter((outcome) => outcome.expected === 'uncertain');
  const uncertainCorrect = uncertainExpected.filter((outcome) => outcome.observed === 'uncertain').length;
  const uncertainBlocked = uncertainExpected.filter((outcome) => outcome.observed === 'block').length;
  const uncertainAllowed = uncertainExpected.filter((outcome) => outcome.observed === 'allow').length;

  console.log('FocusGuard classifier evaluation');
  console.log(
    `provider: ${provider.name} · modelVersion: ${provider.modelVersion} · usesLlm=${provider.usesLlm}`,
  );
  console.log(
    `dataset: ${DATASET} (${cases.length} cases) · minConfidence: ${MIN_CONFIDENCE} · timeout: ${TIMEOUT_MS} ms`,
  );
  console.log('observed applies the deterministic confidence gate; raw is the exact model response.\n');

  console.log(
    'id'.padEnd(10),
    'group'.padEnd(6),
    'goal'.padEnd(5),
    'want'.padEnd(10),
    'got'.padEnd(10),
    'conf'.padEnd(6),
    'raw'.padEnd(7),
    'cat'.padEnd(15),
    'ms'.padEnd(7),
    'reason',
  );
  for (const outcome of outcomes) {
    const flag = outcome.expected === outcome.observed ? ' ' : '!';
    console.log(
      `${flag}${outcome.id}`.padEnd(10),
      outcome.group.padEnd(6),
      outcome.goalKey.padEnd(5),
      outcome.expected.padEnd(10),
      outcome.observed.padEnd(10),
      outcome.confidence.toFixed(2).padEnd(6),
      (outcome.raw?.decision ?? '-').padEnd(7),
      (outcome.raw?.category ?? '-').padEnd(15),
      Math.round(outcome.latencyMs).toString().padEnd(7),
      outcome.errorMessage ?? outcome.reason,
    );
  }

  console.log('\nMetrics (provider errors excluded; uncertain counts as allowed-with-prompt)');
  printMetrics('all scored cases', metrics);
  for (const group of unique(outcomes.map((outcome) => outcome.group))) {
    printMetrics(`group ${group}`, calculateMetrics(outcomes.filter((outcome) => outcome.group === group)));
  }
  for (const goal of unique(outcomes.map((outcome) => outcome.goalKey))) {
    printMetrics(`goal ${goal}`, calculateMetrics(outcomes.filter((outcome) => outcome.goalKey === goal)));
  }
  for (const category of unique(outcomes.map((outcome) => outcome.category))) {
    printMetrics(`category ${category}`, calculateMetrics(outcomes.filter((outcome) => outcome.category === category)));
  }

  console.log('\nConfidence distribution (non-error results)');
  const buckets = [
    { label: '[0.0, 0.2)', min: 0, max: 0.2 },
    { label: '[0.2, 0.4)', min: 0.2, max: 0.4 },
    { label: '[0.4, 0.6)', min: 0.4, max: 0.6 },
    { label: '[0.6, 0.8)', min: 0.6, max: 0.8 },
    { label: '[0.8, 1.0]', min: 0.8, max: 1.01 },
  ];
  for (const bucket of buckets) {
    const count = outcomes.filter(
      (outcome) => outcome.raw && outcome.confidence >= bucket.min && outcome.confidence < bucket.max,
    ).length;
    console.log(`${bucket.label.padEnd(11)} ${count}`);
  }

  const confidentMistakes = outcomes.filter(
    (outcome) =>
      outcome.raw &&
      outcome.confidence >= MIN_CONFIDENCE &&
      outcome.expected !== 'uncertain' &&
      outcome.observed !== 'error' &&
      outcome.observed !== outcome.expected,
  );
  const lostCorrectBlocks = outcomes.filter(
    (outcome) =>
      outcome.raw?.decision === 'block' &&
      outcome.confidence < MIN_CONFIDENCE &&
      outcome.expected === 'block',
  );
  console.log(`confident mistakes (>= ${MIN_CONFIDENCE}): ${confidentMistakes.length}`);
  for (const outcome of confidentMistakes) {
    console.log(`- ${outcome.id}: expected ${outcome.expected}, raw ${outcome.raw?.decision} @ ${outcome.confidence.toFixed(2)} — ${outcome.reason}`);
  }
  console.log(`correct block decisions lost at confidence gate: ${lostCorrectBlocks.length}`);

  if (uncertainExpected.length > 0) {
    console.log(
      `\nUncertainty expectations: ${uncertainCorrect}/${uncertainExpected.length} uncertain, ${uncertainBlocked} blocked, ${uncertainAllowed} allowed, ${uncertainExpected.length - uncertainCorrect - uncertainBlocked - uncertainAllowed} provider errors`,
    );
  }
  const guardSkipped = outcomes.filter((outcome) => outcome.guardSkipped).length;
  console.log(`Signal guard skipped the provider for ${guardSkipped}/${cases.length} cases.`);

  if (providerErrors.length > 0) {
    console.log('\nProvider errors (reported separately from classification mistakes)');
    for (const outcome of providerErrors) {
      console.log(`- ${outcome.id}: ${outcome.errorName}: ${outcome.errorMessage}`);
    }
  }

  const promptTokens = outcomes.reduce((sum, outcome) => sum + (outcome.usage?.promptTokens ?? 0), 0);
  const completionTokens = outcomes.reduce((sum, outcome) => sum + (outcome.usage?.completionTokens ?? 0), 0);
  const costUsd = outcomes.reduce((sum, outcome) => sum + (outcome.usage?.costUsd ?? 0), 0);
  console.log(`\nUsage: ${promptTokens} prompt tokens, ${completionTokens} completion tokens, $${costUsd.toFixed(2)}`);

  const failures: string[] = [];
  if (providerErrors.length > 0) failures.push(`${providerErrors.length} provider errors`);
  if (metrics.precision < MIN_PRECISION) failures.push(`precision ${metrics.precision.toFixed(3)} < ${MIN_PRECISION}`);
  if (metrics.falseBlockRate > MAX_FALSE_BLOCK_RATE) {
    failures.push(`false-block rate ${metrics.falseBlockRate.toFixed(3)} > ${MAX_FALSE_BLOCK_RATE}`);
  }
  if (metrics.falseAllowRate > MAX_FALSE_ALLOW_RATE) {
    failures.push(`false-allow rate ${metrics.falseAllowRate.toFixed(3)} > ${MAX_FALSE_ALLOW_RATE}`);
  }
  if (uncertainBlocked > 0) failures.push(`${uncertainBlocked} insufficient-evidence cases were blocked`);

  if (failures.length > 0) {
    console.log('\nProvisional gate: NOT PASSED');
    for (const failure of failures) console.log(`  - ${failure}`);
    if (GATE) process.exitCode = 1;
  } else {
    console.log('\nProvisional gate: passed');
  }
}

function calculateMetrics(outcomes: Outcome[]): Metrics {
  const scored = outcomes.filter(
    (outcome) => outcome.expected !== 'uncertain' && outcome.observed !== 'error',
  );
  let trueBlock = 0;
  let falseBlock = 0;
  let trueAllow = 0;
  let falseAllow = 0;
  let uncertain = 0;

  for (const outcome of scored) {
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

  const n = scored.length;
  return {
    n,
    accuracy: n === 0 ? 0 : (trueAllow + trueBlock) / n,
    precision: trueBlock + falseBlock === 0 ? 0 : trueBlock / (trueBlock + falseBlock),
    recall: trueBlock + falseAllow === 0 ? 0 : trueBlock / (trueBlock + falseAllow),
    falseBlockRate: trueAllow + falseBlock === 0 ? 0 : falseBlock / (trueAllow + falseBlock),
    falseAllowRate: trueBlock + falseAllow === 0 ? 0 : falseAllow / (trueBlock + falseAllow),
    uncertainRate: n === 0 ? 0 : uncertain / n,
    avgLatencyMs: n === 0 ? 0 : outcomes.reduce((sum, outcome) => sum + outcome.latencyMs, 0) / n,
    counts: { trueBlock, falseBlock, trueAllow, falseAllow, uncertain },
  };
}

function printMetrics(label: string, metrics: Metrics): void {
  console.log(
    `${label.padEnd(28)} n=${String(metrics.n).padStart(2)} acc=${metrics.accuracy.toFixed(3)} ` +
      `prec=${metrics.precision.toFixed(3)} rec=${metrics.recall.toFixed(3)} ` +
      `FP=${metrics.falseBlockRate.toFixed(3)} FN=${metrics.falseAllowRate.toFixed(3)} ` +
      `uncertain=${metrics.uncertainRate.toFixed(3)} avgMs=${Math.round(metrics.avgLatencyMs)}`,
  );
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
