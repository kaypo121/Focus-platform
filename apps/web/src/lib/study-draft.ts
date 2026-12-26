import { z } from 'zod';
import {
  COMPLETION_MODES,
  GOAL_PRIORITIES,
  breakPlanSchema,
  prepareStudySessionResponseSchema,
  recommendedRestrictionSchema,
  studyStrategySchema,
  studyUnderstandingSchema,
  type BreakPlan,
  type CompletionMode,
  type GoalPriority,
  type PrepareStudySessionResponse,
  type RecommendedRestriction,
  type StudyStrategy,
  type StudyUnderstanding,
} from '@focusguard/contracts';

/**
 * Browser-local draft persistence for the Study Focus Mode setup wizard.
 *
 * Drafts are scoped by authenticated user id, validated on read, and contain
 * only form state. Authentication tokens and other secrets are deliberately
 * not part of the schema. No backend API call is made by this module.
 */

export const STUDY_DRAFT_SCHEMA_VERSION = 1;
export const STUDY_DRAFT_STORAGE_PREFIX = 'fg.studyPlanDraft';

export type StudyStep = 1 | 2 | 3 | 4;

export const studyDraftStateSchema = z
  .object({
    step: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    naturalLanguage: z.string().max(4000),
    subject: z.string().max(120),
    topic: z.string().max(160),
    deadline: z.string().max(64),
    priority: z.union([z.enum(GOAL_PRIORITIES), z.literal('')]),
    availableMinutesPerDay: z.number().finite(),
    objectiveId: z.union([z.string().uuid(), z.literal('')]),
    understanding: studyUnderstandingSchema.nullable(),
    understandingWarnings: z.array(z.string().max(1000)).max(100),
    understandingDegraded: z.boolean(),
    strategy: studyStrategySchema.nullable(),
    strategyWarnings: z.array(z.string().max(1000)).max(100),
    strategyDegraded: z.boolean(),
    durationMinutes: z.number().finite(),
    customDuration: z.string().max(32),
    completionMode: z.enum(COMPLETION_MODES),
    maxDurationMinutes: z.number().finite(),
    strictness: z.enum(['normal', 'strict']),
    breakPlan: breakPlanSchema.nullable(),
    saveObjective: z.boolean(),
    selectedRuleIds: z.array(z.string().uuid()).max(100),
    aiRestrictions: z.array(recommendedRestrictionSchema).max(100),
    extraDomain: z.string().max(500),
    extraDomains: z.array(z.string().max(253)).max(100),
    learningResourcesInput: z.string().max(4000).default(''),
    preview: prepareStudySessionResponseSchema.nullable(),
  })
  .strict();

export type StudyDraftState = z.infer<typeof studyDraftStateSchema>;

export type StudyDraftEnvelope = {
  schemaVersion: typeof STUDY_DRAFT_SCHEMA_VERSION;
  userId: string;
  updatedAt: string;
  state: StudyDraftState;
};

const studyDraftEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(STUDY_DRAFT_SCHEMA_VERSION),
    userId: z.string().uuid(),
    updatedAt: z.string().datetime({ offset: true }),
    state: studyDraftStateSchema,
  })
  .strict();

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const DEFAULT_STUDY_DRAFT_STATE: StudyDraftState = {
  step: 1,
  naturalLanguage: '',
  subject: '',
  topic: '',
  deadline: '',
  priority: '',
  availableMinutesPerDay: 120,
  objectiveId: '',
  understanding: null,
  understandingWarnings: [],
  understandingDegraded: false,
  strategy: null,
  strategyWarnings: [],
  strategyDegraded: false,
  durationMinutes: 60,
  customDuration: '60',
  completionMode: 'fixed_duration',
  maxDurationMinutes: 60,
  strictness: 'strict',
  breakPlan: null,
  saveObjective: true,
  selectedRuleIds: [],
  aiRestrictions: [],
  extraDomain: '',
  extraDomains: [],
  learningResourcesInput: '',
  preview: null,
};

/** Defaults shaped for the page's individual useState values. */
export type StudyDraftFields = {
  step: StudyStep;
  naturalLanguage: string;
  subject: string;
  topic: string;
  deadline: string;
  priority: GoalPriority | '';
  availableMinutesPerDay: number;
  objectiveId: string;
  understanding: StudyUnderstanding | null;
  understandingWarnings: string[];
  understandingDegraded: boolean;
  strategy: StudyStrategy | null;
  strategyWarnings: string[];
  strategyDegraded: boolean;
  durationMinutes: number;
  customDuration: string;
  completionMode: CompletionMode;
  maxDurationMinutes: number;
  strictness: 'normal' | 'strict';
  breakPlan: BreakPlan | null;
  saveObjective: boolean;
  selectedRuleIds: string[];
  aiRestrictions: RecommendedRestriction[];
  extraDomain: string;
  extraDomains: string[];
  learningResourcesInput: string;
  preview: PrepareStudySessionResponse | null;
};

export function studyDraftStorageKey(userId: string): string {
  return `${STUDY_DRAFT_STORAGE_PREFIX}.${userId}`;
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
export function saveStudyDraft(
  storage: StorageLike,
  userId: string,
  state: StudyDraftState,
  now: Date = new Date(),
): boolean {
  const parsedState = studyDraftStateSchema.safeParse(state);
  if (!parsedState.success) return false;
  const envelope: StudyDraftEnvelope = {
    schemaVersion: STUDY_DRAFT_SCHEMA_VERSION,
    userId,
    updatedAt: now.toISOString(),
    state: parsedState.data,
  };
  const parsedEnvelope = studyDraftEnvelopeSchema.safeParse(envelope);
  if (!parsedEnvelope.success) return false;
  try {
    storage.setItem(studyDraftStorageKey(userId), JSON.stringify(parsedEnvelope.data));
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
export function loadStudyDraft(storage: StorageLike, userId: string): StudyDraftEnvelope | null {
  const key = studyDraftStorageKey(userId);
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = studyDraftEnvelopeSchema.safeParse(JSON.parse(raw));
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
export function clearStudyDraft(storage: StorageLike | null, userId: string): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(studyDraftStorageKey(userId));
    return true;
  } catch {
    return false;
  }
}

/** True once the user has entered something worth restoring, or moved past step 1. */
export function hasStudyDraftContent(state: StudyDraftState): boolean {
  return (
    state.step !== 1 ||
    state.naturalLanguage.trim() !== '' ||
    state.subject.trim() !== '' ||
    state.topic.trim() !== '' ||
    state.deadline !== '' ||
    state.priority !== '' ||
    state.availableMinutesPerDay !== DEFAULT_STUDY_DRAFT_STATE.availableMinutesPerDay ||
    state.objectiveId !== '' ||
    state.understanding !== null ||
    state.understandingWarnings.length > 0 ||
    state.understandingDegraded ||
    state.strategy !== null ||
    state.strategyWarnings.length > 0 ||
    state.strategyDegraded ||
    state.durationMinutes !== DEFAULT_STUDY_DRAFT_STATE.durationMinutes ||
    state.customDuration !== DEFAULT_STUDY_DRAFT_STATE.customDuration ||
    state.completionMode !== DEFAULT_STUDY_DRAFT_STATE.completionMode ||
    state.maxDurationMinutes !== DEFAULT_STUDY_DRAFT_STATE.maxDurationMinutes ||
    state.strictness !== DEFAULT_STUDY_DRAFT_STATE.strictness ||
    state.breakPlan !== null ||
    state.saveObjective !== DEFAULT_STUDY_DRAFT_STATE.saveObjective ||
    state.aiRestrictions.length > 0 ||
    state.extraDomain.trim() !== '' ||
    state.extraDomains.length > 0 ||
    state.learningResourcesInput.trim() !== '' ||
    state.preview !== null
  );
}

/**
 * Runs the existing final submission action and removes the local draft only
 * after the backend confirms success. A rejected submission leaves the draft
 * untouched. The submit callback is the only thing that creates a session.
 */
export async function submitAndClearStudyDraft<T>(
  storage: StorageLike | null,
  userId: string,
  submit: () => Promise<T>,
): Promise<T> {
  const result = await submit();
  clearStudyDraft(storage, userId);
  return result;
}
