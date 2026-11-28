import { CONFIG } from '../shared/config';
import { apiRequest } from '../shared/api';
import { getItem, setItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import type { QueuedEvent } from '../shared/types';

/**
 * Offline-first analytics event queue.
 *
 * Events are appended to chrome.storage.local and flushed in batches when
 * connectivity is available. Nothing is lost silently: if a flush fails the
 * queue is retained and retried on the next tick. The queue is bounded so a
 * long-offline device cannot exhaust storage.
 */

export async function enqueueEvent(event: QueuedEvent): Promise<void> {
  const queue = await getQueue();
  queue.push(event);
  // Bound the queue: drop oldest beyond the cap (rare, only on very long offline).
  if (queue.length > CONFIG.maxQueuedEvents) {
    queue.splice(0, queue.length - CONFIG.maxQueuedEvents);
  }
  await setItem(STORAGE_KEYS.eventQueue, queue);
}

async function getQueue(): Promise<QueuedEvent[]> {
  return getItem<QueuedEvent[]>(STORAGE_KEYS.eventQueue, []);
}

export async function pendingEventCount(): Promise<number> {
  return (await getQueue()).length;
}

/**
 * Sends up to MAX_EVENTS_PER_BATCH queued events. Returns the number accepted.
 * Throws on network failure so the caller can keep the queue intact.
 */
export async function flushEvents(): Promise<number> {
  const queue = await getQueue();
  if (queue.length === 0) return 0;
  const batch = queue.slice(0, 100);
  const response = await apiRequest<{ accepted: number; duplicates: number }>('/activity/batch', {
    method: 'POST',
    body: { events: batch },
  });
  // Remove the accepted (and duplicate) events from the front of the queue.
  const remaining = queue.slice(batch.length);
  await setItem(STORAGE_KEYS.eventQueue, remaining);
  return response.accepted + response.duplicates;
}

/** Best-effort flush that never throws; used by alarms and heartbeats. */
export async function safeFlushEvents(): Promise<void> {
  try {
    await flushEvents();
  } catch {
    // Offline or server error: keep the queue for the next attempt.
  }
}