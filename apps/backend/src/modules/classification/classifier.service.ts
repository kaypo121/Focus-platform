import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  INVALID_PAGE_IDENTITY,
  MAX_TEXT_EXTRACT_CHARS,
  MAX_VIDEO_DESCRIPTION_CHARS,
  normalizePageIdentity,
  hostnameFromUrl,
  truncate,
  type ClassifyRequest,
  type ClassifyResponse,
} from '@focusguard/contracts';
import { evaluateActivity } from '@focusguard/policy-engine';
import { CONFIG, type AppConfig } from '../../config/env';
import { RateLimitService } from '../../common/rate-limit.service';
import { FlagsService } from '../flags/flags.service';
import { SessionsService } from '../sessions/sessions.service';
import { ClassificationRepository } from './classification.repository';
import { hasSufficientPageEvidence } from './signal-sufficiency';
import {
  CLASSIFIER_PROVIDER,
  ClassifierInvalidOutputError,
  type ClassifierProvider,
} from './providers/classifier-provider.interface';

const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_OPEN_MS = 60_000;
const KILL_SWITCH_KEY = 'classifier_kill_switch';

export type ClassifierStatus = {
  provider: string;
  modelVersion: string;
  usesLlm: boolean;
  killSwitch: boolean;
  circuitOpen: boolean;
  failures: number;
};

@Injectable()
export class ClassifierService {
  private readonly logger = new Logger('ClassifierService');
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(CLASSIFIER_PROVIDER) private readonly provider: ClassifierProvider,
    @Inject(ClassificationRepository) private readonly repo: ClassificationRepository,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
    @Inject(FlagsService) private readonly flags: FlagsService,
  ) {}

  async classify(userId: string, input: ClassifyRequest): Promise<ClassifyResponse> {
    const startedAt = Date.now();
    const { session, policy } = await this.sessions.assertActive(userId, input.sessionId, input.deviceId);
    // Always derive the identity from the URL on the server. A client-supplied
    // identity could otherwise poison the shared goal cache for another page.
    const pageIdentity = normalizePageIdentity(input.signal.url);
    const hasStableIdentity = pageIdentity !== INVALID_PAGE_IDENTITY;
    const host = hostnameFromUrl(input.signal.url) ?? '';

    // Tier 1: deterministic rules. Essential pages, manual blocks and session
    // allowlists resolve here without a cache lookup or an LLM call.
    const ruleDecision = evaluateActivity(policy, new Date(), {
      url: input.signal.url,
      host,
      classification: null,
    });
    if (ruleDecision.reasonCode !== 'classifier_unavailable') {
      return {
        decision: ruleDecision.decision === 'block' ? 'block' : 'allow',
        category: 'unknown',
        confidence: ruleDecision.decision === 'block' ? 1 : ruleDecision.reasonCode === 'uncertain' ? 0 : 1,
        reason: `Deterministic rule: ${ruleDecision.reasonCode}`,
        reasonCode: ruleDecision.reasonCode as ClassifyResponse['reasonCode'],
        source: 'rule',
        modelVersion: 'policy-engine',
        pageIdentity,
        latencyMs: Date.now() - startedAt,
        cachedUntil: null,
      };
    }

    // Tier 1b: empty or generic signals cannot support a relevance decision.
    // Returning uncertainty here avoids a provider call that would otherwise
    // invent content. Manual and essential rules above still take precedence.
    if (!hasSufficientPageEvidence(input.signal)) {
      return this.insufficientEvidence(pageIdentity, startedAt);
    }

    const killSwitch = await this.flags.getBoolean(KILL_SWITCH_KEY, this.config.CLASSIFIER_KILL_SWITCH);
    if (killSwitch) {
      return this.uncertain(pageIdentity, startedAt, 'classifier_kill_switch');
    }

    // Tier 2: goal-scoped cache. Activity sessions skip shared DB cache to avoid cross-session reuse.
    const cacheGoalId =
      hasStableIdentity && !policy.activity && policy.goal.id !== policy.sessionId ? policy.goal.id : null;
    const cached = cacheGoalId ? await this.repo.getCache(cacheGoalId, pageIdentity, new Date()) : undefined;
    if (cached) {
      return {
        decision: cached.decision === 'block' ? 'block' : 'allow',
        category: cached.category as ClassifyResponse['category'],
        confidence: cached.confidence,
        reason: cached.reason,
        reasonCode:
          cached.confidence < policy.classification.minConfidence
            ? 'uncertain'
            : cached.decision === 'block'
              ? 'ai_irrelevant'
              : 'ai_relevant',
        source: 'cache',
        modelVersion: cached.modelVersion,
        pageIdentity,
        latencyMs: Date.now() - startedAt,
        cachedUntil: cached.expiresAt.toISOString(),
      };
    }

    // Cost and abuse controls.
    const limited = this.rateLimit.consume(
      `classify:${userId}`,
      this.config.CLASSIFIER_RATE_LIMIT_PER_MINUTE,
      60_000,
    );
    if (!limited.allowed) {
      return this.uncertain(pageIdentity, startedAt, 'rate_limited');
    }

    if (this.provider.usesLlm) {
      const day = new Date().toISOString().slice(0, 10);
      const usage = await this.repo.getUsage(userId, day);
      if (
        usage.calls >= this.config.CLASSIFIER_DAILY_CALL_BUDGET ||
        usage.costUsd >= this.config.CLASSIFIER_DAILY_COST_BUDGET_USD
      ) {
        return this.uncertain(pageIdentity, startedAt, 'daily_budget_exhausted');
      }
    }

    if (Date.now() < this.circuitOpenUntil) {
      return this.uncertain(pageIdentity, startedAt, 'circuit_open');
    }

    // Tier 3: the configured provider.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.CLASSIFIER_TIMEOUT_MS);
    try {
      const contextTitle = policy.activity?.title ?? policy.goal.title;
      const contextDescription = policy.activity?.description ?? policy.goal.description;
      const result = await this.provider.classify(
        {
          goal: {
            title: contextTitle,
            description: contextDescription,
          },
          page: {
            host,
            path: sanitizePath(input.signal.url),
            title: input.signal.title ? truncate(input.signal.title, 300) : undefined,
            textExtract: input.signal.textExtract
              ? truncate(input.signal.textExtract, MAX_TEXT_EXTRACT_CHARS)
              : undefined,
            video: input.signal.video
              ? {
                  videoId: input.signal.video.videoId,
                  title: input.signal.video.title,
                  channel: input.signal.video.channel,
                  description: input.signal.video.description
                    ? truncate(input.signal.video.description, MAX_VIDEO_DESCRIPTION_CHARS)
                    : undefined,
                }
              : undefined,
          },
          model: this.provider.modelVersion,
        },
        controller.signal,
      );

      this.consecutiveFailures = 0;
      const output = result.output;
      const latencyMs = Date.now() - startedAt;
      const confident = output.confidence >= policy.classification.minConfidence;
      const reasonCode = confident
        ? output.decision === 'block'
          ? 'ai_irrelevant'
          : 'ai_relevant'
        : 'uncertain';

      const expiresAt = new Date(Date.now() + this.config.CLASSIFICATION_CACHE_TTL_DAYS * 24 * 60 * 60 * 1000);
      if (cacheGoalId) {
        await this.repo.putCache({
          goalId: cacheGoalId,
          cacheKey: pageIdentity,
          decision: output.decision,
          category: output.category,
          confidence: output.confidence,
          reason: output.reason,
          modelVersion: output.modelVersion,
          source: this.provider.name,
          expiresAt,
        });
      }

      await this.repo.insertResult({
        sessionId: session.id,
        userId,
        goalId: policy.activity ? null : policy.goal.id,
        pageIdentity,
        url: input.signal.url,
        decision: output.decision,
        category: output.category,
        confidence: output.confidence,
        reason: output.reason,
        reasonCode,
        source: this.provider.name,
        modelVersion: output.modelVersion,
        latencyMs,
      });

      if (this.provider.usesLlm) {
        await this.repo.recordUsage(userId, new Date().toISOString().slice(0, 10), result.usage);
      }

      return {
        decision: output.decision,
        category: output.category,
        confidence: output.confidence,
        reason: output.reason,
        reasonCode,
        source: mapSource(this.provider.name),
        modelVersion: output.modelVersion,
        pageIdentity,
        latencyMs,
        cachedUntil: expiresAt.toISOString(),
      };
    } catch (error) {
      this.onFailure(error);
      return this.uncertain(pageIdentity, startedAt, 'classifier_error');
    } finally {
      clearTimeout(timeout);
    }
  }

  async status(): Promise<ClassifierStatus> {
    const killSwitch = await this.flags.getBoolean(KILL_SWITCH_KEY, this.config.CLASSIFIER_KILL_SWITCH);
    return {
      provider: this.provider.name,
      modelVersion: this.provider.modelVersion,
      usesLlm: this.provider.usesLlm,
      killSwitch,
      circuitOpen: Date.now() < this.circuitOpenUntil,
      failures: this.consecutiveFailures,
    };
  }

  private onFailure(error: unknown): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      this.circuitOpenUntil = Date.now() + CIRCUIT_OPEN_MS;
    }
    // Log the error class only: provider bodies can contain account details.
    this.logger.warn(
      JSON.stringify({
        event: 'classification_failed',
        errorType: error instanceof Error ? error.name : 'unknown',
        invalidOutput: error instanceof ClassifierInvalidOutputError,
        failures: this.consecutiveFailures,
      }),
    );
  }

  private uncertain(pageIdentity: string, startedAt: number, detail: string): ClassifyResponse {
    return {
      decision: 'allow',
      category: 'unknown',
      confidence: 0,
      reason: `Classification unavailable (${detail}); page allowed with a prompt.`,
      reasonCode: 'classifier_unavailable',
      source: 'fallback',
      modelVersion: 'none',
      pageIdentity,
      latencyMs: Date.now() - startedAt,
      cachedUntil: null,
    };
  }

  private insufficientEvidence(pageIdentity: string, startedAt: number): ClassifyResponse {
    return {
      decision: 'allow',
      category: 'unknown',
      confidence: 0,
      reason: 'Insufficient page evidence; page allowed with a prompt.',
      reasonCode: 'uncertain',
      source: 'fallback',
      modelVersion: 'none',
      pageIdentity,
      latencyMs: Date.now() - startedAt,
      cachedUntil: null,
    };
  }
}

/**
 * Only the path is sent to the provider. Query strings frequently carry
 * tokens, search terms and tracking ids, so they are stripped except for the
 * YouTube video id, which is required for video-level classification.
 */
function sanitizePath(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const videoId = url.searchParams.get('v');
    if (videoId && /^[\w-]{6,20}$/.test(videoId)) return `${url.pathname}?v=${videoId}`;
    return url.pathname;
  } catch {
    return '/';
  }
}

/** Maps a provider name to the public decision-source vocabulary. */
function mapSource(name: 'openai' | 'ollama' | 'heuristic' | 'mock'): 'llm' | 'heuristic' | 'fallback' {
  if (name === 'openai' || name === 'ollama') return 'llm';
  if (name === 'heuristic') return 'heuristic';
  return 'fallback';
}
