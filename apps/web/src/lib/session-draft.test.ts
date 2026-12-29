import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_SESSION_DRAFT_STATE,
  SESSION_DRAFT_SCHEMA_VERSION,
  SESSION_DRAFT_STORAGE_PREFIX,
  clearSessionDraft,
  hasSessionDraftContent,
  loadSessionDraft,
  saveSessionDraft,
  sessionDraftStorageKey,
  submitAndClearSessionDraft,
  type SessionDraftState,
  type StorageLike,
} from './session-draft.ts';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const DEVICE_ID = '33333333-3333-4333-8333-333333333333';
const RESTRICTION_A = '44444444-4444-4444-8444-444444444444';
const RESTRICTION_B = '55555555-5555-4555-8555-555555555555';
const NOW = '2026-12-27T10:00:00.000Z';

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

function draftWith(overrides: Partial<SessionDraftState> = {}): SessionDraftState {
  return { ...DEFAULT_SESSION_DRAFT_STATE, ...overrides };
}

function samplePlan() {
  return {
    summary: 'Review cell biology in two focused blocks.',
    taskBreakdown: [
      { title: 'Read notes', description: 'Review mitosis and meiosis.', estimatedMinutes: 25 },
      { title: 'Practise questions', description: 'Answer past-paper questions.', estimatedMinutes: 25 },
    ],
    recommendedSessionMinutes: 50,
    recommendedSessionsPerDay: 2,
    suggestedBreakMinutes: 10,
    recommendedCategories: ['education'],
    warnings: [],
    deadlineAware: true,
  };
}

function samplePreview() {
  return {
    session: {
      id: USER_A,
      goalId: USER_A,
      goalTitle: 'Biology exam revision',
      activityType: 'study' as const,
      activityTitle: 'Biology exam revision',
      activityDescription: 'Revise cell division',
      deviceId: DEVICE_ID,
      status: 'configuring' as const,
      strictness: 'strict' as const,
      completionMode: 'fixed_duration' as const,
      maxDurationMinutes: null,
      breakPlan: { focusMinutes: 25, breakMinutes: 5 },
      durationMinutes: 50,
      startAt: null,
      scheduledEndAt: null,
      actualEndAt: null,
      taskCompletedAt: null,
      completedReason: null,
      createdAt: NOW,
    },
    preview: {
      goalTitle: 'Biology exam revision',
      goalDescription: 'Revise cell division',
      expectedOutcome: 'Explain mitosis clearly',
      activityType: 'study' as const,
      activityTitle: 'Biology exam revision',
      activityDescription: 'Revise cell division',
      durationMinutes: 50,
      startAt: NOW,
      expectedEndAt: '2026-12-27T10:50:00.000Z',
      strictness: 'strict' as const,
      restrictions: [{ kind: 'domain' as const, value: 'social.example', label: 'Social media' }],
      learningResources: [{ kind: 'domain' as const, value: 'khanacademy.org', label: '' }],
      warnings: ['Strict mode prevents pausing.'],
    },
    serverTime: NOW,
  };
}

describe('session draft autosave and restoration', () => {
  it('does not treat empty defaults or standing restrictions alone as draft content', () => {
    assert.equal(hasSessionDraftContent(DEFAULT_SESSION_DRAFT_STATE), false);
    assert.equal(
      hasSessionDraftContent(draftWith({ selected: [RESTRICTION_A, RESTRICTION_B] })),
      false,
    );
    assert.equal(hasSessionDraftContent(draftWith({ activityTitle: 'Study biology' })), true);
    assert.equal(hasSessionDraftContent(draftWith({ step: 2 })), true);
    assert.equal(hasSessionDraftContent(draftWith({ breakPlan: { focusMinutes: 25, breakMinutes: 5 } })), true);
  });

  it('restores Steps 1 and 2 values after navigating away and returning', () => {
    const storage = memoryStorage();
    const step2 = draftWith({
      step: 2,
      goalId: USER_A,
      activityType: 'coding',
      activityTitle: 'Build the inventory API',
      activityDescription: 'Implement CRUD endpoints with tests',
      durationMinutes: 45,
      customDuration: '45',
      strictness: 'normal',
      breakPlan: { focusMinutes: 25, breakMinutes: 5 },
      selected: [RESTRICTION_A],
      plan: samplePlan(),
    });

    assert.equal(saveSessionDraft(storage, USER_A, step2, new Date(NOW)), true);
    // Leaving the page and returning creates a fresh read against the same storage.
    const restored = loadSessionDraft(storage, USER_A);

    assert.notEqual(restored, null);
    assert.deepEqual(restored?.state, step2);
    assert.equal(restored?.schemaVersion, SESSION_DRAFT_SCHEMA_VERSION);
    assert.equal(restored?.updatedAt, NOW);
  });

  it('restores Step 3 with selected restrictions and learning resources after visiting Dashboard', () => {
    const storage = memoryStorage();
    const step3 = draftWith({
      step: 3,
      activityTitle: 'Biology exam revision',
      activityDescription: 'Revise cell division',
      durationMinutes: 50,
      customDuration: '50',
      selected: [RESTRICTION_A, RESTRICTION_B],
      learningResourcesInput: 'khanacademy.org\nhttps://www.youtube.com/watch?v=abc123',
      plan: samplePlan(),
    });

    assert.equal(saveSessionDraft(storage, USER_A, step3), true);
    const restored = loadSessionDraft(storage, USER_A);

    assert.equal(restored?.state.step, 3);
    assert.deepEqual(restored?.state.selected, [RESTRICTION_A, RESTRICTION_B]);
    assert.equal(restored?.state.learningResourcesInput, 'khanacademy.org\nhttps://www.youtube.com/watch?v=abc123');
    assert.equal(restored?.state.plan?.summary, samplePlan().summary);
  });

  it('restores Step 4 review state and preview values after a browser refresh', () => {
    const storage = memoryStorage();
    const preview = samplePreview();
    const step4 = draftWith({
      step: 4,
      goalId: USER_A,
      activityTitle: 'Biology exam revision',
      activityDescription: 'Revise cell division',
      customDuration: '50',
      breakPlan: { focusMinutes: 25, breakMinutes: 5 },
      selected: [RESTRICTION_A],
      learningResourcesInput: 'khanacademy.org',
      preview,
    });

    assert.equal(saveSessionDraft(storage, USER_A, step4), true);
    const restored = loadSessionDraft(storage, USER_A);

    assert.equal(restored?.state.step, 4);
    assert.deepEqual(restored?.state.preview, preview);
    assert.equal(restored?.state.preview?.session.id, USER_A);
    assert.equal(restored?.state.preview?.preview.activityTitle, 'Biology exam revision');
    assert.equal(restored?.state.preview?.preview.durationMinutes, 50);
  });

  it('preserves the draft across repeated navigations without resetting values or step', () => {
    const storage = memoryStorage();
    let current = draftWith({ step: 1, activityTitle: 'Write thesis chapter' });
    saveSessionDraft(storage, USER_A, current);

    // Simulate visiting several pages and returning after each one.
    for (const nextStep of [2, 3, 2, 3] as const) {
      const restored = loadSessionDraft(storage, USER_A);
      assert.notEqual(restored, null);
      current = { ...restored!.state, step: nextStep };
      saveSessionDraft(storage, USER_A, current);
    }

    const finalDraft = loadSessionDraft(storage, USER_A);
    assert.equal(finalDraft?.state.step, 3);
    assert.equal(finalDraft?.state.activityTitle, 'Write thesis chapter');
  });
});

describe('session draft lifecycle', () => {
  it('clears the draft only after the backend confirms the session started', async () => {
    const storage = memoryStorage();
    saveSessionDraft(storage, USER_A, draftWith({ step: 4, preview: samplePreview(), activityTitle: 'Biology' }));

    let draftStillPresentDuringStart = false;
    let startCalls = 0;
    const start = async () => {
      startCalls += 1;
      draftStillPresentDuringStart = loadSessionDraft(storage, USER_A) !== null;
      return { sessionId: USER_A };
    };

    const result = await submitAndClearSessionDraft(storage, USER_A, start);

    assert.deepEqual(result, { sessionId: USER_A });
    assert.equal(startCalls, 1);
    assert.equal(draftStillPresentDuringStart, true);
    assert.equal(loadSessionDraft(storage, USER_A), null);
    assert.equal(storage.data.has(sessionDraftStorageKey(USER_A)), false);
  });

  it('preserves the draft when the session-start request fails so the user can retry', async () => {
    const storage = memoryStorage();
    const saved = draftWith({ step: 4, preview: samplePreview(), activityTitle: 'Biology' });
    saveSessionDraft(storage, USER_A, saved);

    const start = async () => {
      throw new Error('Network unavailable');
    };

    await assert.rejects(() => submitAndClearSessionDraft(storage, USER_A, start), /Network unavailable/);
    assert.deepEqual(loadSessionDraft(storage, USER_A)?.state, saved);
  });

  it('supports explicit draft deletion without touching other users', () => {
    const storage = memoryStorage();
    saveSessionDraft(storage, USER_A, draftWith({ activityTitle: 'User A draft' }));
    saveSessionDraft(storage, USER_B, draftWith({ activityTitle: 'User B draft' }));

    assert.equal(clearSessionDraft(storage, USER_A), true);
    assert.equal(loadSessionDraft(storage, USER_A), null);
    assert.equal(loadSessionDraft(storage, USER_B)?.state.activityTitle, 'User B draft');
  });
});

describe('session draft user isolation and storage safety', () => {
  it('never shows one user draft in another user account', () => {
    const storage = memoryStorage();
    saveSessionDraft(storage, USER_A, draftWith({ activityTitle: 'User A secret plan' }));

    assert.equal(loadSessionDraft(storage, USER_B), null);
    assert.equal(storage.data.has(sessionDraftStorageKey(USER_A)), true);
    assert.equal(storage.data.has(sessionDraftStorageKey(USER_B)), false);
    assert.equal(sessionDraftStorageKey(USER_A), `${SESSION_DRAFT_STORAGE_PREFIX}.${USER_A}`);

    saveSessionDraft(storage, USER_B, draftWith({ activityTitle: 'User B plan' }));
    assert.equal(loadSessionDraft(storage, USER_A)?.state.activityTitle, 'User A secret plan');
    assert.equal(loadSessionDraft(storage, USER_B)?.state.activityTitle, 'User B plan');
  });

  it('rejects and removes corrupted, malformed or outdated stored drafts', () => {
    const storage = memoryStorage();
    const key = sessionDraftStorageKey(USER_A);

    storage.setItem(key, '{not json');
    assert.equal(loadSessionDraft(storage, USER_A), null);
    assert.equal(storage.data.has(key), false);

    storage.setItem(
      key,
      JSON.stringify({ schemaVersion: 999, userId: USER_A, updatedAt: NOW, state: DEFAULT_SESSION_DRAFT_STATE }),
    );
    assert.equal(loadSessionDraft(storage, USER_A), null);
    assert.equal(storage.data.has(key), false);

    storage.setItem(
      key,
      JSON.stringify({ schemaVersion: SESSION_DRAFT_SCHEMA_VERSION, userId: USER_A, updatedAt: NOW, state: { step: 1 } }),
    );
    assert.equal(loadSessionDraft(storage, USER_A), null);
    assert.equal(storage.data.has(key), false);

    // Step 4 without a prepared preview cannot be restored as a blank review screen.
    storage.setItem(
      key,
      JSON.stringify({
        schemaVersion: SESSION_DRAFT_SCHEMA_VERSION,
        userId: USER_A,
        updatedAt: NOW,
        state: draftWith({ step: 4, preview: null }),
      }),
    );
    assert.equal(loadSessionDraft(storage, USER_A), null);
    assert.equal(storage.data.has(key), false);

    // A draft copied under another user's key is ignored and removed.
    saveSessionDraft(storage, USER_A, draftWith({ activityTitle: 'User A draft' }));
    storage.setItem(sessionDraftStorageKey(USER_B), storage.data.get(key)!);
    assert.equal(loadSessionDraft(storage, USER_B), null);
    assert.equal(storage.data.has(sessionDraftStorageKey(USER_B)), false);
    assert.equal(loadSessionDraft(storage, USER_A)?.state.activityTitle, 'User A draft');
  });

  it('refuses to persist secrets or unexpected fields in a draft', () => {
    const storage = memoryStorage();
    const polluted = {
      ...draftWith({ activityTitle: 'Study biology' }),
      accessToken: 'secret-token',
    } as SessionDraftState;

    assert.equal(saveSessionDraft(storage, USER_A, polluted), false);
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

    assert.equal(loadSessionDraft(failing, USER_A), null);
    assert.equal(saveSessionDraft(failing, USER_A, draftWith({ activityTitle: 'Study biology' })), false);
    assert.equal(clearSessionDraft(failing, USER_A), false);
    assert.equal(clearSessionDraft(null, USER_A), false);
  });
});
