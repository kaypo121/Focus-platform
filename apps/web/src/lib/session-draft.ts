import { z } from 'zod';
import {
  ACTIVITY_TYPES,
  STRICTNESS_LEVELS,
  breakPlanSchema,
  focusPlanSchema,
  prepareSessionResponseSchema,
  type ActivityType,
  type BreakPlan,
  type FocusPlan,
  type PrepareSessionResponse,
} from '@focusguard/contracts';

/**
 * Browser-local draft persistence for the Start Session setup wizard.
 *
 * Drafts are scoped by authenticated user id, validated on read, and contain
 * only form state. Authentication tokens and other secrets are deliberately
 * not part of the schema. No backend API call is made by this module.
 */

export const SESSION_DRAFT_SCHEMA_VERSION = 1;
export const SESSION_DRAFT_STORAGE_PREFIX = 'fg.sessionDraft';

export type SessionStep = 1 | 2 | 3 | 4;

export const sessionDraftStateSchema = z
  .object({
    step: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    goalId: z.union([z.string().uuid(), z.literal('')]),
    activityType: z.enum(ACTIVITY_TYPES),
    activityTitle: z.string().max(120),
    activityDescription: z.string().max(2000),
    durationMinutes: z.number().finite(),
    customDuration: z.string().max(32),
    strictness: z.enum(STRICTNESS_LEVELS),
    breakPlan: breakPlanSchema.nullable(),
    selected: z.array(z.string().uuid()).max(100),
    learningResourcesInput: z.string().max(4000),
    plan: focusPlanSchema.nullable(),
    preview: prepareSessionResponseSchema.nullable(),
  })
  .strict()
  .superRefine((state, ctx) => {
    if (state.step === 4 && state.preview === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Step 4 requires a prepared session preview.',
        path: ['preview'],
      });
    }
  });

export type SessionDraftState = z.infer<typeof sessionDraftStateSchema>;

export type SessionDraftEnvelope = {
  schemaVersion: typeof SESSION_DRAFT_SCHEMA_VERSION;
  userId: string;
  updatedAt: string;
  state: SessionDraftState;
};

const sessionDraftEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(SESSION_DRAFT_SCHEMA_VERSION),
    userId: z.string().uuid(),
    updatedAt: z.string().datetime({ offset: true }),
    state: sessionDraftStateSchema,
  })
  .strict();

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const DEFAULT_SESSION_DRAFT_STATE: SessionDraftState = {
  step: 1,
  goalId: '',
  activityType: 'study',
  activityTitle: '',
  activityDescription: '',
  durationMinutes: 50,
  customDuration: '50',
  strictness: 'strict',
  breakPlan: null,
  selected: [],
  learningResourcesInput: '',
  plan: null,
  preview: null,
};

export type SessionDraftFields = {
  step: SessionStep;
  goalId: string;
  activityType: ActivityType;
  activityTitle: string;
  activityDescription: string;
  durationMinutes: number;
  customDuration: string;
  strictness: 'normal' | 'strict';
  breakPlan: BreakPlan | null;
  selected: string[];
  learningResourcesInput: string;
  plan: FocusPlan | null;
  preview: PrepareSessionResponse | null;
};

export function sessionDraftStorageKey(userId: string): string {
  return `${SESSION_DRAFT_STORAGE_PREFIX}.${userId}`;
}

function safeRemove(storage: StorageLike, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Validates and saves a draft for one user. Returns false when browser storage
 * is unavailable/rejects the write, or when the payload does not match the
 * schema (for example if an unexpected secret field was attached).
 */
export function saveSessionDraft(
  storage: StorageLike,
  userId: string,
  state: SessionDraftState,
  now: Date = new Date(),
): boolean {
  const parsedState = sessionDraftStateSchema.safeParse(state);
  if (!parsedState.success) return false;
  const envelope: SessionDraftEnvelope = {
    schemaVersion: SESSION_DRAFT_SCHEMA_VERSION,
    userId,
    updatedAt: now.toISOString(),
    state: parsedState.data,
  };
  const parsedEnvelope = sessionDraftEnvelopeSchema.safeParse(envelope);
  if (!parsedEnvelope.success) return false;
  try {
    storage.setItem(sessionDraftStorageKey(userId), JSON.stringify(parsedEnvelope.data));
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads and validates a draft for one user. Missing, malformed, outdated or
 * cross-user entries are ignored safely; malformed entries are removed when
 * storage permits. Never throws.
 */
export function loadSessionDraft(storage: StorageLike, userId: string): SessionDraftEnvelope | null {
  const key = sessionDraftStorageKey(userId);
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = sessionDraftEnvelopeSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.userId !== userId) {
      safeRemove(storage, key);
      return null;
    }
    return parsed.data;
  } catch {
    safeRemove(storage, key);
    return null;
  }
}

/** Removes one user's saved draft. Never throws. Returns whether storage was available. */
export function clearSessionDraft(storage: StorageLike | null, userId: string): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(sessionDraftStorageKey(userId));
    return true;
  } catch {
    return false;
  }
}

/**
 * True once the user has entered something worth restoring, or moved past step 1.
 * `selected` is ignored on its own because a fresh visit pre-selects the user's
 * standing restrictions; that alone must not create a stored draft.
 */
export function hasSessionDraftContent(state: SessionDraftState): boolean {
  return (
    state.step !== 1 ||
    state.goalId !== '' ||
    state.activityType !== DEFAULT_SESSION_DRAFT_STATE.activityType ||
    state.activityTitle.trim() !== '' ||
    state.activityDescription.trim() !== '' ||
    state.durationMinutes !== DEFAULT_SESSION_DRAFT_STATE.durationMinutes ||
    state.customDuration !== DEFAULT_SESSION_DRAFT_STATE.customDuration ||
    state.strictness !== DEFAULT_SESSION_DRAFT_STATE.strictness ||
    state.breakPlan !== null ||
    state.learningResourcesInput.trim() !== '' ||
    state.plan !== null ||
    state.preview !== null
  );
}

/**
 * Runs the existing final submission action and removes the local draft only
 * after the backend confirms success. A rejected submission leaves the draft
 * untouched. The submit callback is the only thing that starts the session.
 */
export async function submitAndClearSessionDraft<T>(
  storage: StorageLike | null,
  userId: string,
  submit: () => Promise<T>,
): Promise<T> {
  const result = await submit();
  clearSessionDraft(storage, userId);
  return result;
}
