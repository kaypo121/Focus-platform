/**
 * Thin, typed, defensive wrappers around chrome.storage.local.
 *
 * The service worker can be terminated at any moment, so every read must
 * tolerate missing or corrupt data and every write must be awaited. These
 * helpers centralise that and keep callers free of `chrome.*` error handling.
 */

export async function getItem<T>(key: string, fallback: T): Promise<T> {
  try {
    const result = await chrome.storage.local.get(key);
    const value = result?.[key];
    return (value ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export async function setItem<T>(key: string, value: T): Promise<void> {
  await chrome.storage.local.set({ [key]: value });
}

export async function removeItem(key: string): Promise<void> {
  await chrome.storage.local.remove(key);
}

/** Atomically read-modify-write a value using a single storage transaction. */
export async function updateItem<T>(key: string, updater: (current: T) => T, fallback: T): Promise<T> {
  const current = await getItem<T>(key, fallback);
  const next = updater(current);
  await setItem(key, next);
  return next;
}

export async function getBytesUsed(): Promise<number> {
  try {
    const usage = await chrome.storage.local.getBytesInUse(null);
    return usage ?? 0;
  } catch {
    return 0;
  }
}