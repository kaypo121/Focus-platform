import type { ClassifierOutput } from '@focusguard/contracts';

export type ClassifierPage = {
  /** Hostname only (no query string) - minimises data sent to the provider. */
  host: string;
  /** Path only, query string stripped except for meaningful video ids. */
  path: string;
  title?: string;
  textExtract?: string;
  video?: {
    videoId?: string;
    title?: string;
    channel?: string;
    description?: string;
  };
};

export type ClassifierInput = {
  goal: { title: string; description: string };
  page: ClassifierPage;
  model: string;
};

export type ClassifierUsage = {
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
};

export type ClassifierResult = {
  output: ClassifierOutput;
  usage: ClassifierUsage;
};

export interface ClassifierProvider {
  readonly name: 'openai' | 'ollama' | 'heuristic' | 'mock';
  /** True when the provider makes a paid network call (budget applies). */
  readonly usesLlm: boolean;
  modelVersion: string;
  classify(input: ClassifierInput, signal: AbortSignal): Promise<ClassifierResult>;
}

export class ClassifierInvalidOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClassifierInvalidOutputError';
  }
}

export class ClassifierUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClassifierUnavailableError';
  }
}

export const CLASSIFIER_PROVIDER = 'CLASSIFIER_PROVIDER';
