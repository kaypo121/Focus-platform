import { getItem, removeItem, setItem } from './storage';
import type { BlockContext } from './messages';

/**
 * Block-context hand-off between the service worker and the block page.
 * Stored under a short-lived key referenced by the redirect URL so no page
 * text is ever placed in the URL itself.
 */

const PREFIX = 'blockContext:';
const TTL_MS = 10 * 60_000;

type StoredContext = { context: BlockContext; expiresAt: number };

export async function storeBlockContext(context: BlockContext): Promise<string> {
  const id = crypto.randomUUID();
  const record: StoredContext = { context, expiresAt: Date.now() + TTL_MS };
  await setItem(`${PREFIX}${id}`, record);
  return id;
}

export async function loadBlockContext(id: string): Promise<BlockContext | null> {
  const record = await getItem<StoredContext | null>(`${PREFIX}${id}`, null as unknown as StoredContext);
  if (!record) return null;
  if (record.expiresAt < Date.now()) {
    await removeItem(`${PREFIX}${id}`);
    return null;
  }
  return record.context;
}

export async function clearBlockContext(id: string): Promise<void> {
  await removeItem(`${PREFIX}${id}`);
}
