import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { classifierOutputSchema } from '@focusguard/contracts';
import { CONFIG, type AppConfig } from '../../../config/env';
import {
  ClassifierInvalidOutputError,
  ClassifierUnavailableError,
  type ClassifierInput,
  type ClassifierProvider,
  type ClassifierResult,
} from './classifier-provider.interface';
import { buildUserPrompt, SYSTEM_PROMPT } from './classifier.prompt';

/**
 * Ollama provider — calls the local Ollama HTTP API.
 *
 * Uses the `/api/chat` endpoint with `format: "json"` so Ollama constrains
 * its output to valid JSON without markdown fences.  Any model that fits in
 * memory and can follow a strict classification prompt works; `llama3.2` and
 * `mistral` are well-tested choices.
 *
 * The provider treats itself as an LLM for budget and rate-limit purposes so
 * you can cap how many Ollama calls per minute are made from one process.  The
 * cost tracking always records $0.00 (local inference, no token billing).
 *
 * Configuration (backend .env):
 *   CLASSIFIER_PROVIDER=ollama
 *   OLLAMA_BASE_URL=http://localhost:11434   # default
 *   OLLAMA_MODEL=llama3.2                   # any pulled model
 *   OLLAMA_KEEP_ALIVE=30m                   # keep the model loaded between calls
 *   CLASSIFIER_TIMEOUT_MS=30000             # Ollama is slower than cloud APIs
 *
 * Loading llama3.2 from scratch can take far longer than the classifier
 * timeout (especially on CPU-only hosts). To avoid turning the first request
 * into a timeout, the model is preloaded asynchronously when the app starts
 * and every request asks Ollama to keep it resident for OLLAMA_KEEP_ALIVE.
 */
@Injectable()
export class OllamaClassifierProvider implements ClassifierProvider, OnModuleInit {
  readonly name = 'ollama' as const; // public records report source 'llm'
  readonly usesLlm = true;
  readonly modelVersion: string;

  private readonly logger = new Logger('OllamaClassifierProvider');
  private readonly baseUrl: string;
  private readonly keepAlive: string;
  private readonly requestHeaders: Record<string, string>;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {
    this.baseUrl = config.OLLAMA_BASE_URL.replace(/\/$/, '');
    this.modelVersion = config.OLLAMA_MODEL;
    this.keepAlive = config.OLLAMA_KEEP_ALIVE || '30m';

    this.requestHeaders = {
      'content-type': 'application/json',
      ...(config.OLLAMA_API_KEY
        ? { authorization: `Bearer ${config.OLLAMA_API_KEY}` }
        : {}),
    };
  }

  /** Start preloading the model without blocking API startup. Safe to call more than once. */
  onModuleInit(): void {
    void this.warmUp();
  }

  private async warmUp(): Promise<void> {
    const startedAt = Date.now();
    const controller = new AbortController();
    // A cold CPU model load can take minutes; the warm-up is not on the request path.
    const timeout = setTimeout(() => controller.abort(), 300_000);
    try {
      const response = await fetch(`${this.baseUrl}/api/generate`, {
        method: 'POST',
        signal: controller.signal,
        redirect: 'error',
        headers: this.requestHeaders,
        body: JSON.stringify({
          model: this.modelVersion,
          prompt: '',
          stream: false,
          keep_alive: this.keepAlive,
        }),
      });
      if (!response.ok) {
        this.logger.warn(
          JSON.stringify({
            event: 'ollama_warmup_failed',
            model: this.modelVersion,
            status: response.status,
            durationMs: Date.now() - startedAt,
          }),
        );
        return;
      }
      await response.arrayBuffer().catch(() => undefined);
      this.logger.log(
        JSON.stringify({
          event: 'ollama_warmup_completed',
          model: this.modelVersion,
          durationMs: Date.now() - startedAt,
        }),
      );
    } catch (error) {
      this.logger.warn(
        JSON.stringify({
          event: 'ollama_warmup_failed',
          model: this.modelVersion,
          errorType: error instanceof Error ? error.name : 'unknown',
          durationMs: Date.now() - startedAt,
        }),
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  async classify(input: ClassifierInput, signal: AbortSignal): Promise<ClassifierResult> {
    const url = `${this.baseUrl}/api/chat`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        signal,
        redirect: 'error',
        headers: this.requestHeaders,
        body: JSON.stringify({
          model: this.modelVersion,
          stream: false,
          format: 'json',
          keep_alive: this.keepAlive,
          options: {
            temperature: 0,
            num_predict: 220,
          },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: buildUserPrompt(input.goal, input.page, this.modelVersion) },
          ],
        }),
      });
    } catch (error) {
      // Network error — Ollama not running or unreachable.
      throw new ClassifierUnavailableError(
        `Ollama unreachable at ${this.baseUrl}: ${(error as Error).message}`,
      );
    }

    if (!response.ok) {
      throw new ClassifierUnavailableError(
        `Ollama responded with HTTP ${response.status}`,
      );
    }

    let body: OllamaChatResponse;
    try {
      body = (await response.json()) as OllamaChatResponse;
    } catch {
      throw new ClassifierInvalidOutputError('Ollama returned non-JSON response body');
    }

    const content = body?.message?.content;
    if (!content) {
      throw new ClassifierInvalidOutputError('Ollama returned empty message content');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(stripCodeFence(content));
    } catch {
      throw new ClassifierInvalidOutputError('Ollama message content is not valid JSON');
    }

    // We own modelVersion; small models often omit or mangle it.
    const withVersion =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? { ...(parsed as Record<string, unknown>), modelVersion: this.modelVersion }
        : parsed;
    const validated = classifierOutputSchema.safeParse(withVersion);
    if (!validated.success) {
      throw new ClassifierInvalidOutputError(
        `Ollama output failed schema validation: ${validated.error.issues[0]?.message ?? 'unknown'}`,
      );
    }

    // The model is not allowed to claim a different version than the one configured.
    // For Ollama, the model name in the output may be absent or different; we override it.
    const output = { ...validated.data, modelVersion: this.modelVersion };

    return {
      output,
      usage: {
        // Ollama does report eval_count / prompt_eval_count but billing is $0.
        promptTokens: body.prompt_eval_count ?? 0,
        completionTokens: body.eval_count ?? 0,
        costUsd: 0,
      },
    };
  }
}

type OllamaChatResponse = {
  model?: string;
  message?: { role?: string; content?: string };
  done?: boolean;
  prompt_eval_count?: number;
  eval_count?: number;
};

function stripCodeFence(content: string): string {
  const trimmed = content.trim();
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  }
  return trimmed;
}
