import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_STUDY_DRAFT_STATE,
  STUDY_DRAFT_SCHEMA_VERSION,
  STUDY_DRAFT_STORAGE_PREFIX,
  clearStudyDraft,
  hasStudyDraftContent,
  loadStudyDraft,
  saveStudyDraft,
  studyDraftStorageKey,
  submitAndClearStudyDraft,
  type StorageLike,
  type StudyDraftState,
} from './study-draft.ts';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function draftWith(overrides: Partial<StudyDraftState> = {}): StudyDraftState {
  return { ...DEFAULT_STUDY_DRAFT_STATE, ...overrides };
}

function sampleUnderstanding() {
  return {
    subject: 'Database Management',
    topic: 'Normalization',
    learningObjectives: ['Understand 1NF, 2NF and 3NF'],
    deadlineAt: null,
    priority: 'high' as const,
    expectedOutcomes: ['Apply normalization to a schema'],
    relevantCategories: ['education', 'programming'],
    recommendedRestrictions: [
      { kind: 'domain' as const, value: 'social.example', label: 'Social media', reason: 'Distracting' },
    ],
    potentialDistractions: ['Social feeds'],
    modelVersion: 'heuristic-v1',
    source: 'heuristic' as const,
  };
}

function sampleStrategy() {
  return {
    summary: 'Review normalization then practise SQL.',
    activities: [
      { title: 'Read notes', description: 'Review 1NF to 3NF', estimatedMinutes: 25, kind: 'review' as const },
    ],
    milestones: [],
    resources: [],
    focusSessionMinutes: 45,
    sessionsPerDay: 2,
    suggestedBreakMinutes: 10,
    recommendedRestrictions: [
      { kind: 'domain' as const, value: 'video.example', label: 'Video streaming', reason: 'Distracting' },
    ],
    expectedOutcomes: ['Apply normalization'],
    warnings: [],
    deadlineAware: false,
    modelVersion: 'heuristic-v1',
    source: 'heuristic' as const,
  };
}

describe('study draft autosave and restoration', () => {
  it('does not treat empty defaults as draft content', () => {
    assert.equal(hasStudyDraftContent(DEFAULT_STUDY_DRAFT_STATE), false);
    assert.equal(hasStudyDraftContent(draftWith({ naturalLanguage: 'Study databases' })), true);
    assert.equal(hasStudyDraftContent(draftWith({ step: 2 })), true);
  });

  it('restores a partially completed step 1 draft after navigating away and returning', () => {
    const storage = memoryStorage();
    const partial = draftWith({
      step: 1,
      naturalLanguage: 'I need to study Database Management and normalization.',
      subject: 'Database Management',
      topic: 'Normalization',
      deadline: '2026-12-28T09:30',
      priority: 'high',
      availableMinutesPerDay: 180,
    });

    assert.equal(saveStudyDraft(storage, USER_A, partial, new Date('2026-12-26T10:00:00.000Z')), true);
    // Leaving the page and returning creates a fresh read against the same storage.
    const restored = loadStudyDraft(storage, USER_A);

    assert.notEqual(restored, null);
    assert.deepEqual(restored?.state, partial);
    assert.equal(restored?.schemaVersion, STUDY_DRAFT_SCHEMA_VERSION);
    assert.equal(restored?.updatedAt, '2026-12-26T10:00:00.000Z');
  });

  it('restores every step, including generated understanding, strategy and step 3 settings', () => {
    const storage = memoryStorage();
    const understanding = sampleUnderstanding();
    const strategy = sampleStrategy();
    const full = draftWith({
      step: 3,
      naturalLanguage: 'Study normalization for my exam.',
      understanding,
      understandingWarnings: ['Heuristic fallback used.'],
      understandingDegraded: true,
      strategy,
      strategyWarnings: ['Strategy is provisional.'],
      strategyDegraded: true,
      durationMinutes: 45,
      customDuration: '45',
      completionMode: 'task_completion',
      maxDurationMinutes: 90,
      strictness: 'normal',
      breakPlan: { focusMinutes: 25, breakMinutes: 5 },
      saveObjective: false,
      selectedRuleIds: [USER_B],
      aiRestrictions: understanding.recommendedRestrictions,
      extraDomain: 'games.example',
      extraDomains: ['games.example', 'news.example'],
    });

    assert.equal(saveStudyDraft(storage, USER_A, full), true);
    // A reload reads the complete draft back without needing to re-run AI.
    assert.deepEqual(loadStudyDraft(storage, USER_A)?.state, full);
  });

  it('keeps earlier fields when moving forward and back through wizard steps', () => {
    const storage = memoryStorage();
    const step1 = draftWith({ step: 1, naturalLanguage: 'Study SQL joins', subject: 'Databases' });
    saveStudyDraft(storage, USER_A, step1);
    saveStudyDraft(storage, USER_A, { ...step1, step: 2, understanding: sampleUnderstanding() });
    saveStudyDraft(storage, USER_A, {
      ...step1,
      step: 3,
      understanding: sampleUnderstanding(),
      strategy: sampleStrategy(),
    });

    const restored = loadStudyDraft(storage, USER_A);
    assert.equal(restored?.state.step, 3);
    assert.equal(restored?.state.naturalLanguage, 'Study SQL joins');
    assert.equal(restored?.state.subject, 'Databases');
    assert.equal(restored?.state.strategy?.summary, 'Review normalization then practise SQL.');
  });

  it('restores step 4 preview state after a refresh', () => {
    const storage = memoryStorage();
    const preview = {
      session: {
        id: USER_A,
        goalId: USER_A,
        goalTitle: 'Study normalization',
        deviceId: USER_B,
        status: 'configuring',
        strictness: 'strict',
        completionMode: 'fixed_duration',
        maxDurationMinutes: null,
        breakPlan: null,
        durationMinutes: 60,
        startAt: null,
        scheduledEndAt: null,
        actualEndAt: null,
        taskCompletedAt: null,
        completedReason: null,
        createdAt: '2026-12-26T10:00:00.000Z',
      },
      understanding: sampleUnderstanding(),
      strategy: sampleStrategy(),
      appliedRestrictions: [],
      learningResources: [],
      warnings: [],
      serverTime: '2026-12-26T10:00:00.000Z',
    } satisfies NonNullable<StudyDraftState['preview']>;
    const state = draftWith({ step: 4, naturalLanguage: 'Study normalization', preview });

    assert.equal(saveStudyDraft(storage, USER_A, state), true);
    assert.equal(loadStudyDraft(storage, USER_A)?.state.step, 4);
    assert.equal(loadStudyDraft(storage, USER_A)?.state.preview?.session.id, USER_A);
  });
});

describe('study draft lifecycle', () => {
  it('clears the draft only after the backend confirms successful creation', async () => {
    const storage = memoryStorage();
    saveStudyDraft(storage, USER_A, draftWith({ step: 3, naturalLanguage: 'Study SQL' }));

    let draftStillPresentDuringSubmit = false;
    let submitCalls = 0;
    const submit = async () => {
      submitCalls += 1;
      draftStillPresentDuringSubmit = loadStudyDraft(storage, USER_A) !== null;
      return { sessionId: 'created' };
    };

    const result = await submitAndClearStudyDraft(storage, USER_A, submit);

    assert.deepEqual(result, { sessionId: 'created' });
    assert.equal(submitCalls, 1);
    assert.equal(draftStillPresentDuringSubmit, true);
    assert.equal(loadStudyDraft(storage, USER_A), null);
    assert.equal(storage.data.has(studyDraftStorageKey(USER_A)), false);
  });

  it('preserves the draft when submission fails', async () => {
    const storage = memoryStorage();
    const saved = draftWith({ step: 4, naturalLanguage: 'Study SQL' });
    saveStudyDraft(storage, USER_A, saved);

    const submit = async () => {
      throw new Error('Network unavailable');
    };

    await assert.rejects(() => submitAndClearStudyDraft(storage, USER_A, submit), /Network unavailable/);
    assert.deepEqual(loadStudyDraft(storage, USER_A)?.state, saved);
  });

  it('supports explicit draft deletion without touching other users', () => {
    const storage = memoryStorage();
    saveStudyDraft(storage, USER_A, draftWith({ naturalLanguage: 'User A draft' }));
    saveStudyDraft(storage, USER_B, draftWith({ naturalLanguage: 'User B draft' }));

    assert.equal(clearStudyDraft(storage, USER_A), true);
    assert.equal(loadStudyDraft(storage, USER_A), null);
    assert.equal(loadStudyDraft(storage, USER_B)?.state.naturalLanguage, 'User B draft');
  });
});

describe('study draft user isolation and storage safety', () => {
  it('never leaks drafts between users and stores each under its own user id', () => {
    const storage = memoryStorage();
    saveStudyDraft(storage, USER_A, draftWith({ naturalLanguage: 'User A secret plan' }));

    assert.equal(loadStudyDraft(storage, USER_B), null);
    assert.equal(storage.data.has(studyDraftStorageKey(USER_A)), true);
    assert.equal(storage.data.has(studyDraftStorageKey(USER_B)), false);
    assert.equal(studyDraftStorageKey(USER_A), `${STUDY_DRAFT_STORAGE_PREFIX}.${USER_A}`);

    saveStudyDraft(storage, USER_B, draftWith({ naturalLanguage: 'User B plan' }));
    assert.equal(loadStudyDraft(storage, USER_A)?.state.naturalLanguage, 'User A secret plan');
    assert.equal(loadStudyDraft(storage, USER_B)?.state.naturalLanguage, 'User B plan');
  });

  it('rejects and removes corrupted, malformed or outdated stored drafts', () => {
    const storage = memoryStorage();
    const key = studyDraftStorageKey(USER_A);

    storage.setItem(key, '{not json');
    assert.equal(loadStudyDraft(storage, USER_A), null);
    assert.equal(storage.data.has(key), false);

    storage.setItem(
      key,
      JSON.stringify({ schemaVersion: 999, userId: USER_A, updatedAt: new Date().toISOString(), state: DEFAULT_STUDY_DRAFT_STATE }),
    );
    assert.equal(loadStudyDraft(storage, USER_A), null);
    assert.equal(storage.data.has(key), false);

    storage.setItem(
      key,
      JSON.stringify({ schemaVersion: STUDY_DRAFT_SCHEMA_VERSION, userId: USER_A, updatedAt: new Date().toISOString(), state: { step: 1 } }),
    );
    assert.equal(loadStudyDraft(storage, USER_A), null);
    assert.equal(storage.data.has(key), false);

    // A draft copied under another user's key is ignored and removed.
    saveStudyDraft(storage, USER_A, draftWith({ naturalLanguage: 'User A draft' }));
    storage.setItem(studyDraftStorageKey(USER_B), storage.data.get(key)!);
    assert.equal(loadStudyDraft(storage, USER_B), null);
    assert.equal(storage.data.has(studyDraftStorageKey(USER_B)), false);
    assert.equal(loadStudyDraft(storage, USER_A)?.state.naturalLanguage, 'User A draft');
  });

  it('refuses to persist secrets or unexpected fields in a draft', () => {
    const storage = memoryStorage();
    const polluted = {
      ...draftWith({ naturalLanguage: 'Study SQL' }),
      accessToken: 'secret-token',
    } as StudyDraftState;

    assert.equal(saveStudyDraft(storage, USER_A, polluted), false);
    assert.equal(storage.data.size, 0);
  });

  it('handles unavailable storage without throwing', () => {
    const failing: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };

    assert.equal(loadStudyDraft(failing, USER_A), null);
    assert.equal(saveStudyDraft(failing, USER_A, draftWith({ naturalLanguage: 'Study SQL' })), false);
    assert.equal(clearStudyDraft(failing, USER_A), false);
    assert.equal(clearStudyDraft(null, USER_A), false);
  });
});
