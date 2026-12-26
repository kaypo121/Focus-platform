import { normalizePageIdentity } from '@focusguard/contracts';
import type { ClassifyResponse } from '@focusguard/contracts';
import { apiRequest, ApiError } from '../shared/api';
import { getItem, setItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import type { CachedClassification } from '../shared/types';
import type { PageSignals } from '../shared/messages';

/**
 * Goal-aware classification client.
 *
 * The extension never calls an LLM directly and never makes the final decision.
 * It asks the backend, which applies deterministic rules, a goal-scoped cache
 * and (only if needed) the LLM. The signed policy's engine remains the final
 * authority; this client only supplies a `ClassificationInput`.
 *
 * A small local cache keyed by goal + page identity avoids repeat network calls
 * for the same page within a session. Cache entries are goal-scoped by storing
 * the goal id in the key.
 */

const LOCAL_CACHE_TTL_MS = 10 * 60_000;

type LocalCache = Record<string, CachedClassification>;

async function readCache(): Promise<LocalCache> {
  return getItem<LocalCache>(STORAGE_KEYS.classificationCache, {});
}

async function writeCache(cache: LocalCache): Promise<void> {
  await setItem(STORAGE_KEYS.classificationCache, cache);
}

function cacheKey(goalId: string, pageIdentity: string): string {
  return `${goalId}::${pageIdentity}`;
}

async function getCached(goalId: string, pageIdentity: string): Promise<CachedClassification | null> {
  const cache = await readCache();
  const entry = cache[cacheKey(goalId, pageIdentity)];
  if (!entry) return null;
  const expiry = Date.parse(entry.cachedUntil);
  if (!Number.isFinite(expiry) || expiry < Date.now()) {
    delete cache[cacheKey(goalId, pageIdentity)];
    await writeCache(cache);
    return null;
  }
  return entry;
}

async function putCached(goalId: string, pageIdentity: string, value: CachedClassification): Promise<void> {
  const cache = await readCache();
  cache[cacheKey(goalId, pageIdentity)] = value;
  await writeCache(cache);
}

export type ClassifyResult =
  | { ok: true; classification: CachedClassification; pageIdentity: string }
  | { ok: false; reason: 'offline' | 'unavailable' | 'error'; message: string };

/**
 * Classifies a page for the active goal. Returns a normalised classification the
 * policy engine can consume, or a failure that the engine treats as uncertainty
 * (never as a block).
 */
export async function classifyPage(input: {
  sessionId: string;
  deviceId: string;
  goalId: string;
  signals: PageSignals;
}): Promise<ClassifyResult> {
  const pageIdentity = normalizePageIdentity(input.signals.url);

  const cached = await getCached(input.goalId, pageIdentity);
  if (cached) {
    return { ok: true, classification: cached, pageIdentity };
  }

  try {
    const response = await apiRequest<ClassifyResponse>('/classify', {
      method: 'POST',
      body: {
        sessionId: input.sessionId,
        deviceId: input.deviceId,
        signal: input.signals,
        pageIdentity,
      },
    });

    const parsedUntil = response.cachedUntil ? Date.parse(response.cachedUntil) : NaN;
    const classification: CachedClassification = {
      decision: response.decision,
      category: response.category,
      confidence: response.confidence,
      reason: response.reason,
      source: response.source === 'rule' ? 'rule' : response.source,
      modelVersion: response.modelVersion,
      cachedAt: new Date().toISOString(),
      cachedUntil: Number.isFinite(parsedUntil)
        ? response.cachedUntil!
        : new Date(Date.now() + LOCAL_CACHE_TTL_MS).toISOString(),
    };
    await putCached(input.goalId, pageIdentity, classification);
    return { ok: true, classification, pageIdentity };
  } catch (error) {
    if (error instanceof ApiError) {
      // Budget exhausted / kill switch / classifier unavailable: treat as
      // uncertainty upstream, never as a block.
      return { ok: false, reason: 'unavailable', message: error.message };
    }
    return { ok: false, reason: 'offline', message: (error as Error).message };
  }
}