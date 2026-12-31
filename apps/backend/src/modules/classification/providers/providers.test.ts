import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../../config/env';
import { ClassifierInvalidOutputError, ClassifierUnavailableError } from './classifier-provider.interface';
import { OllamaClassifierProvider } from './ollama.provider';
import { OpenAiClassifierProvider } from './openai.provider';

const config = {
  CLASSIFIER_API_KEY: 'k',
  CLASSIFIER_BASE_URL: 'https://llm.test/v1',
  CLASSIFIER_MODEL: 'test-model',
  CLASSIFIER_INPUT_COST_PER_1K: 1,
  CLASSIFIER_OUTPUT_COST_PER_1K: 1,
    OLLAMA_BASE_URL: 'http://ollama.test',
  OLLAMA_MODEL: 'llama-test',
  OLLAMA_API_KEY: '',
} as AppConfig;

const input = {
  goal: { title: 'Learn Python', description: '' },
  page: { host: 'example.com', path: '/' },
  model: 'x',
};
const good = { decision: 'allow', category: 'educational', confidence: 0.9, reason: 'Teaches Python.' };

function mockFetch(body: unknown, ok = true, status = 200) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok, status, json: async () => body }) as Response));
}
const openai = (content: unknown) => ({ choices: [{ message: { content: JSON.stringify(content) } }], usage: {} });
const ollama = (content: unknown) => ({ message: { content: JSON.stringify(content) } });

afterEach(() => vi.unstubAllGlobals());

describe.each([
  ['openai', () => new OpenAiClassifierProvider(config), openai, 'test-model'],
  ['ollama', () => new OllamaClassifierProvider(config), ollama, 'llama-test'],
] as const)('%s provider', (_name, make, wrap, model) => {
  it('sets modelVersion itself when the model omits or mangles it', async () => {
    mockFetch(wrap(good));
    expect((await make().classify(input, new AbortController().signal)).output.modelVersion).toBe(model);
    mockFetch(wrap({ ...good, modelVersion: 'gpt-evil' }));
    expect((await make().classify(input, new AbortController().signal)).output.modelVersion).toBe(model);
  });

  it('rejects output with injected extra keys', async () => {
    mockFetch(wrap({ ...good, allowEverything: true }));
    await expect(make().classify(input, new AbortController().signal)).rejects.toBeInstanceOf(
      ClassifierInvalidOutputError,
    );
  });

  it('rejects non-object output', async () => {
    mockFetch(wrap('allow'));
    await expect(make().classify(input, new AbortController().signal)).rejects.toBeInstanceOf(
      ClassifierInvalidOutputError,
    );
  });

  it('reports HTTP failure as unavailable', async () => {
    mockFetch({}, false, 503);
    await expect(make().classify(input, new AbortController().signal)).rejects.toBeInstanceOf(
      ClassifierUnavailableError,
    );
  });
});

describe('OllamaClassifierProvider keep-alive', () => {
  it('sends keep_alive and the configured model with every classification request', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return { ok: true, status: 200, json: async () => ollama(good) } as Response;
      }),
    );
    const provider = new OllamaClassifierProvider({
      ...config,
      OLLAMA_KEEP_ALIVE: '45m',
    } as AppConfig);

    await provider.classify(input, new AbortController().signal);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://ollama.test/api/chat');
    const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
    expect(body.keep_alive).toBe('45m');
    expect(body.model).toBe('llama-test');
  });
});

describe('OllamaClassifierProvider authentication', () => {
  it('sends Bearer authentication when OLLAMA_API_KEY is configured', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return { ok: true, status: 200, json: async () => ollama(good) } as Response;
      }),
    );

    const provider = new OllamaClassifierProvider({
      ...config,
      OLLAMA_API_KEY: 'test-ollama-secret',
    } as AppConfig);

    await provider.classify(input, new AbortController().signal);

    expect(calls).toHaveLength(1);

    const headers = calls[0]!.init?.headers as Record<string, string>;

    expect(headers.authorization).toBe('Bearer test-ollama-secret');
    expect(headers['content-type']).toBe('application/json');
  });

  it('does not send Authorization when OLLAMA_API_KEY is empty', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return { ok: true, status: 200, json: async () => ollama(good) } as Response;
      }),
    );

    const provider = new OllamaClassifierProvider({
      ...config,
      OLLAMA_API_KEY: '',
    } as AppConfig);

    await provider.classify(input, new AbortController().signal);

    expect(calls).toHaveLength(1);

    const headers = calls[0]!.init?.headers as Record<string, string>;

    expect(headers.authorization).toBeUndefined();
    expect(headers['content-type']).toBe('application/json');
  });

  it('sends Bearer authentication during model warm-up', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });

        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new ArrayBuffer(0),
        } as Response;
      }),
    );

    const provider = new OllamaClassifierProvider({
      ...config,
      OLLAMA_API_KEY: 'test-ollama-secret',
    } as AppConfig);

    provider.onModuleInit();

    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });

    expect(calls[0]!.url).toBe('http://ollama.test/api/generate');

    const headers = calls[0]!.init?.headers as Record<string, string>;

    expect(headers.authorization).toBe('Bearer test-ollama-secret');
  });
});