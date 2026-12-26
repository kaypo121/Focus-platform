import { Inject, Injectable } from '@nestjs/common';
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
 * OpenAI-compatible chat completions adapter. Any provider exposing the same
 * shape (OpenAI, Azure-compatible gateways, Together, Groq, vLLM...) works by
 * changing CLASSIFIER_BASE_URL / CLASSIFIER_MODEL, without touching the
 * extension or the policy engine.
 */
@Injectable()
export class OpenAiClassifierProvider implements ClassifierProvider {
  readonly name = 'openai' as const;
  readonly usesLlm = true;
  readonly modelVersion: string;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {
    this.modelVersion = config.CLASSIFIER_MODEL;
  }

  async classify(input: ClassifierInput, signal: AbortSignal): Promise<ClassifierResult> {
    if (!this.config.CLASSIFIER_API_KEY) {
      throw new ClassifierUnavailableError('CLASSIFIER_API_KEY is not configured');
    }

    const response = await fetch(`${this.config.CLASSIFIER_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.config.CLASSIFIER_API_KEY}`,
      },
      body: JSON.stringify({
        model: this.config.CLASSIFIER_MODEL,
        temperature: 0,
        max_tokens: 220,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserPrompt(input.goal, input.page, this.modelVersion) },
        ],
      }),
    });

    if (!response.ok) {
      // Never echo the provider body: it can contain account details.
      throw new ClassifierUnavailableError(`Classifier provider responded with ${response.status}`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) throw new ClassifierInvalidOutputError('Provider returned no content');

    let parsed: unknown;
    try {
      parsed = JSON.parse(stripCodeFence(content));
    } catch {
      throw new ClassifierInvalidOutputError('Provider returned non-JSON content');
    }

    // We own modelVersion; small models often omit or mangle it.
    const withVersion =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? { ...(parsed as Record<string, unknown>), modelVersion: this.modelVersion }
        : parsed;
    const validated = classifierOutputSchema.safeParse(withVersion);
    if (!validated.success) {
      throw new ClassifierInvalidOutputError('Provider output failed schema validation');
    }

    const promptTokens = payload.usage?.prompt_tokens ?? 0;
    const completionTokens = payload.usage?.completion_tokens ?? 0;
    return {
      // The model is not allowed to claim a different version than configured: we set it.
      output: { ...validated.data, modelVersion: this.modelVersion },
      usage: {
        promptTokens,
        completionTokens,
        costUsd:
          (promptTokens / 1000) * this.config.CLASSIFIER_INPUT_COST_PER_1K +
          (completionTokens / 1000) * this.config.CLASSIFIER_OUTPUT_COST_PER_1K,
      },
    };
  }
}

function stripCodeFence(content: string): string {
  const trimmed = content.trim();
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  }
  return trimmed;
}
