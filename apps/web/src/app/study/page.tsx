'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type {
  BreakPlan,
  CompletionMode,
  Device,
  GoalPriority,
  PrepareStudySessionRequest,
  PrepareStudySessionResponse,
  RecommendedRestriction,
  Restriction,
  SessionRestriction,
  StartSessionResponse,
  StudyObjective,
  StudyObjectiveList,
  StudyStrategy,
  StudyStrategyResponse,
  StudyUnderstanding,
  StudyUnderstandingRequest,
  StudyUnderstandingResponse,
} from '@focusguard/contracts';
import {
  BREAK_PRESETS,
  CATEGORY_LABELS,
  COMPLETION_MODE_DESCRIPTIONS,
  COMPLETION_MODE_LABELS,
  COMPLETION_MODES,
  GOAL_PRIORITIES,
  MAX_DURATION_MINUTES,
  MIN_DURATION_MINUTES,
  breakPlanLabel,
} from '@focusguard/contracts';
import { apiRequest, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { strictnessLabel } from '@/lib/labels';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';
import { useActiveSessionRedirect } from '@/lib/use-active-session';
import {
  DEFAULT_STUDY_DRAFT_STATE,
  clearStudyDraft,
  hasStudyDraftContent,
  loadStudyDraft,
  saveStudyDraft,
  submitAndClearStudyDraft,
  type StudyDraftState,
  type StudyStep,
} from '@/lib/study-draft';

const PRESET_DURATIONS = [30, 60, 120, 180, 240];
const DRAFT_SAVE_DELAY_MS = 500;

type Step = StudyStep;
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Study Focus Mode.
 *
 * The user describes what they are studying in natural language; the AI (or a
 * deterministic fallback when no model is configured) returns a structured
 * understanding and a strategy. The user reviews and edits the recommended
 * restrictions, adds their own, then prepares and commits a strict session
 * through the ordinary session pipeline.
 *
 * The setup wizard autosaves to browser storage, keyed by the authenticated
 * user id, so navigating away or reloading restores the draft.
 */
export default function StudyPage() {
  const authed = useRequireAuth();
  const { user } = useAuth();
  // Returning to Study while a session is active resumes the original session
  // instead of showing step 1 of the setup wizard again. The draft stays saved.
  const checkingActive = useActiveSessionRedirect(Boolean(authed && user));
  if (!authed || !user || checkingActive) return <AuthLoading />;
  return <StudyPlanner key={user.id} userId={user.id} />;
}

function StudyPlanner({ userId }: { userId: string }) {
  const router = useRouter();

  const [objectives, setObjectives] = useState<StudyObjective[]>([]);
  const [restrictions, setRestrictions] = useState<Restriction[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [step, setStep] = useState<Step>(1);

  // Step 1 — describe the objective.
  const [naturalLanguage, setNaturalLanguage] = useState('');
  const [subject, setSubject] = useState('');
  const [topic, setTopic] = useState('');
  const [deadline, setDeadline] = useState('');
  const [priority, setPriority] = useState<GoalPriority | ''>('');
  const [availableMinutesPerDay, setAvailableMinutesPerDay] = useState(120);
  const [objectiveId, setObjectiveId] = useState('');

  const [understanding, setUnderstanding] = useState<StudyUnderstanding | null>(null);
  const [understandingWarnings, setUnderstandingWarnings] = useState<string[]>([]);
  const [understandingDegraded, setUnderstandingDegraded] = useState(false);

  // Step 2 — strategy.
  const [strategy, setStrategy] = useState<StudyStrategy | null>(null);
  const [strategyWarnings, setStrategyWarnings] = useState<string[]>([]);
  const [strategyDegraded, setStrategyDegraded] = useState(false);

  // Step 3 — configuration.
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [customDuration, setCustomDuration] = useState('60');
  const [completionMode, setCompletionMode] = useState<CompletionMode>('fixed_duration');
  const [maxDurationMinutes, setMaxDurationMinutes] = useState(60);
  const [strictness, setStrictness] = useState<'normal' | 'strict'>('strict');
  const [breakPlan, setBreakPlan] = useState<BreakPlan | null>(null);
  const [saveObjective, setSaveObjective] = useState(true);
  const [selectedRuleIds, setSelectedRuleIds] = useState<string[]>([]);
  const [aiRestrictions, setAiRestrictions] = useState<RecommendedRestriction[]>([]);
  const [extraDomain, setExtraDomain] = useState('');
  const [extraDomains, setExtraDomains] = useState<string[]>([]);
  const [learningResourcesInput, setLearningResourcesInput] = useState('');

  const [preview, setPreview] = useState<PrepareStudySessionResponse | null>(null);

  // Autosave draft state. The draft is not written until initial restoration
  // finishes, so default values cannot overwrite an existing saved draft.
  const [draftHydrated, setDraftHydrated] = useState(false);
  const [draftExists, setDraftExists] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const draftExistsRef = useRef(false);
  const restoredDraftRef = useRef(false);
  const skipHydrationSaveRef = useRef(false);
  const completedRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestDraftRef = useRef<StudyDraftState>({ ...DEFAULT_STUDY_DRAFT_STATE });

  const draftState = useMemo<StudyDraftState>(() => ({
    step,
    naturalLanguage,
    subject,
    topic,
    deadline,
    priority,
    availableMinutesPerDay,
    objectiveId,
    understanding,
    understandingWarnings,
    understandingDegraded,
    strategy,
    strategyWarnings,
    strategyDegraded,
    durationMinutes,
    customDuration,
    completionMode,
    maxDurationMinutes,
    strictness,
    breakPlan,
    saveObjective,
    selectedRuleIds,
    aiRestrictions,
    extraDomain,
    extraDomains,
    learningResourcesInput,
    preview,
  }), [
    step,
    naturalLanguage,
    subject,
    topic,
    deadline,
    priority,
    availableMinutesPerDay,
    objectiveId,
    understanding,
    understandingWarnings,
    understandingDegraded,
    strategy,
    strategyWarnings,
    strategyDegraded,
    durationMinutes,
    customDuration,
    completionMode,
    maxDurationMinutes,
    strictness,
    breakPlan,
    saveObjective,
    selectedRuleIds,
    aiRestrictions,
    extraDomain,
    extraDomains,
    learningResourcesInput,
    preview,
  ]);
  latestDraftRef.current = draftState;

  function applyDraftState(draft: StudyDraftState): void {
    setStep(draft.step);
    setNaturalLanguage(draft.naturalLanguage);
    setSubject(draft.subject);
    setTopic(draft.topic);
    setDeadline(draft.deadline);
    setPriority(draft.priority);
    setAvailableMinutesPerDay(draft.availableMinutesPerDay);
    setObjectiveId(draft.objectiveId);
    setUnderstanding(draft.understanding);
    setUnderstandingWarnings(draft.understandingWarnings);
    setUnderstandingDegraded(draft.understandingDegraded);
    setStrategy(draft.strategy);
    setStrategyWarnings(draft.strategyWarnings);
    setStrategyDegraded(draft.strategyDegraded);
    setDurationMinutes(draft.durationMinutes);
    setCustomDuration(draft.customDuration);
    setCompletionMode(draft.completionMode);
    setMaxDurationMinutes(draft.maxDurationMinutes);
    setStrictness(draft.strictness);
    setBreakPlan(draft.breakPlan);
    setSaveObjective(draft.saveObjective);
    setSelectedRuleIds(draft.selectedRuleIds);
    setAiRestrictions(draft.aiRestrictions);
    setExtraDomain(draft.extraDomain);
    setExtraDomains(draft.extraDomains);
    setLearningResourcesInput(draft.learningResourcesInput);
    setPreview(draft.preview);
  }

  function resetDraftState(): void {
    applyDraftState({
      ...DEFAULT_STUDY_DRAFT_STATE,
      selectedRuleIds: restrictions.map((restriction) => restriction.id),
    });
  }

  function discardDraft(): void {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveRef.current = false;
    draftExistsRef.current = false;
    restoredDraftRef.current = false;
    skipHydrationSaveRef.current = false;
    completedRef.current = false;
    clearStudyDraft(browserStorage(), userId);
    setConfirmDiscard(false);
    setDraftExists(false);
    setSaveStatus('idle');
    setError('');
    resetDraftState();
  }

  // Restore the authenticated user's draft once on mount, after the server
  // lists have loaded. The component is keyed by user id, so switching users
  // mounts a fresh instance and never sees another account's draft.
  useEffect(() => {
    const storage = browserStorage();
    const saved = storage ? loadStudyDraft(storage, userId) : null;
    if (saved) {
      applyDraftState(saved.state);
      draftExistsRef.current = true;
      restoredDraftRef.current = true;
      skipHydrationSaveRef.current = true;
      setDraftExists(true);
      setSaveStatus('saved');
    }
    setDraftHydrated(true);
  }, [userId]);

  // Debounced autosave for every field, including partially completed steps.
  useEffect(() => {
    if (!draftHydrated || completedRef.current) return;
    if (skipHydrationSaveRef.current) {
      skipHydrationSaveRef.current = false;
      return;
    }
    if (!hasStudyDraftContent(draftState) && !draftExistsRef.current) return;

    setSaveStatus('saving');
    pendingSaveRef.current = true;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const storage = browserStorage();
      const ok = storage ? saveStudyDraft(storage, userId, latestDraftRef.current) : false;
      pendingSaveRef.current = false;
      if (ok) {
        draftExistsRef.current = true;
        setDraftExists(true);
        setSaveStatus('saved');
      } else {
        setSaveStatus('error');
      }
    }, DRAFT_SAVE_DELAY_MS);

    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [draftState, draftHydrated, userId]);

  // Flush a pending debounced save when navigating away, reloading or hiding
  // the tab. Skipped after a successful submission cleared the draft.
  useEffect(() => {
    const flush = (updateUi: boolean) => {
      if (!pendingSaveRef.current || completedRef.current) return;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const storage = browserStorage();
      const ok = storage ? saveStudyDraft(storage, userId, latestDraftRef.current) : false;
      pendingSaveRef.current = false;
      if (ok) {
        draftExistsRef.current = true;
        if (updateUi) {
          setDraftExists(true);
          setSaveStatus('saved');
        }
      } else if (updateUi) {
        setSaveStatus('error');
      }
    };
    const onPageHide = () => flush(false);
    const onBeforeUnload = () => flush(false);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush(true);
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flush(false);
    };
  }, [userId]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [o, r, d] = await Promise.all([
        apiRequest<StudyObjectiveList>('/study/objectives'),
        apiRequest<{ restrictions: Restriction[] }>('/restrictions'),
        apiRequest<{ devices: Device[] }>('/devices'),
      ]);
      setObjectives(o.objectives);
      setRestrictions(r.restrictions);
      // Saved restrictions are the user's standing blocks, so include them in
      // every study session by default. They can still be deselected in step 3.
      // A restored draft keeps its own selections.
      if (!restoredDraftRef.current) {
        setSelectedRuleIds(r.restrictions.map((restriction) => restriction.id));
      }
      setDevices(d.devices);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (draftHydrated) void load(); }, [draftHydrated, load]);

  const extension = useMemo(
    () => devices.find((d) => d.type === 'chrome_extension' || d.type === 'edge_extension') ?? null,
    [devices],
  );

  const durationValid =
    Number.isInteger(durationMinutes) &&
    durationMinutes >= MIN_DURATION_MINUTES &&
    durationMinutes <= MAX_DURATION_MINUTES;
  const maxDurationValid =
    completionMode === 'fixed_duration' ||
    (Number.isInteger(maxDurationMinutes) &&
      maxDurationMinutes >= durationMinutes &&
      maxDurationMinutes <= MAX_DURATION_MINUTES);
  const draftHasContent = hasStudyDraftContent(draftState);
  const saveStatusLabel =
    saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved' : saveStatus === 'error' ? 'Unable to save' : '';

  const recommendedPool = useMemo(() => {
    const pool = new Map<string, RecommendedRestriction>();
    for (const r of understanding?.recommendedRestrictions ?? []) pool.set(`${r.kind}:${r.value}`, r);
    for (const r of strategy?.recommendedRestrictions ?? []) pool.set(`${r.kind}:${r.value}`, r);
    return [...pool.values()];
  }, [understanding, strategy]);

  function setDuration(value: number) { setDurationMinutes(value); setCustomDuration(String(value)); if (value > maxDurationMinutes) setMaxDurationMinutes(value); }
  function onCustomDuration(value: string) {
    setCustomDuration(value);
    const parsed = Number(value);
    if (Number.isInteger(parsed)) { setDurationMinutes(parsed); if (parsed > maxDurationMinutes) setMaxDurationMinutes(parsed); }
  }

  function applyObjective(objective: StudyObjective): void {
    setObjectiveId(objective.id);
    setSubject(objective.subject);
    setTopic(objective.topic);
    setNaturalLanguage(objective.sourceText || objective.description);
    setDeadline(objective.deadlineAt ? objective.deadlineAt.slice(0, 16) : '');
    setPriority(objective.priority);
    setUnderstanding({
      subject: objective.subject,
      topic: objective.topic,
      learningObjectives: objective.learningObjectives.length > 0 ? objective.learningObjectives : [objective.title],
      deadlineAt: objective.deadlineAt,
      priority: objective.priority,
      expectedOutcomes: objective.expectedOutcomes,
      relevantCategories: objective.relevantCategories,
      recommendedRestrictions: objective.recommendedRestrictions,
      potentialDistractions: [],
      modelVersion: 'stored-objective',
      source: 'heuristic',
    });
    setAiRestrictions(objective.recommendedRestrictions);
    setUnderstandingWarnings(['Loaded from a saved objective.']);
    setUnderstandingDegraded(false);
    setStep(3);
  }

  async function understand(): Promise<void> {
    if (naturalLanguage.trim().length < 10) { setError('Describe what you want to study (at least 10 characters).'); return; }
    setBusy(true);
    setError('');
    try {
      const body: StudyUnderstandingRequest = {
        naturalLanguage: naturalLanguage.trim(),
        ...(subject.trim() ? { subject: subject.trim() } : {}),
        ...(topic.trim() ? { topic: topic.trim() } : {}),
        ...(deadline ? { deadlineAt: new Date(deadline).toISOString() } : {}),
        ...(priority ? { priority } : {}),
        availableMinutesPerDay,
      };
      const response = await apiRequest<StudyUnderstandingResponse>('/study/understanding', { method: 'POST', body });
      setObjectiveId('');
      setUnderstanding(response.understanding);
      setUnderstandingWarnings(response.warnings);
      setUnderstandingDegraded(response.degraded);
      setAiRestrictions(response.understanding.recommendedRestrictions);
      setStrategy(null);
      setStep(2);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not understand the study objective.');
    } finally {
      setBusy(false);
    }
  }

  async function generateStrategy(): Promise<void> {
    if (!understanding) return;
    setBusy(true);
    setError('');
    try {
      const response = await apiRequest<StudyStrategyResponse>('/study/strategy', {
        method: 'POST',
        body: { understanding, availableMinutesPerDay },
      });
      setStrategy(response.strategy);
      setStrategyWarnings(response.warnings);
      setStrategyDegraded(response.degraded);
      setDuration(response.strategy.focusSessionMinutes);
      setMaxDurationMinutes(Math.max(response.strategy.focusSessionMinutes, durationMinutes));
      if (response.strategy.recommendedRestrictions.length > 0) setAiRestrictions(response.strategy.recommendedRestrictions);
      setStep(3);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not generate a study strategy.');
    } finally {
      setBusy(false);
    }
  }

  function toggleRule(id: string): void {
    setSelectedRuleIds((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  }
  function toggleAiRestriction(restriction: RecommendedRestriction): void {
    setAiRestrictions((current) => {
      const exists = current.some((r) => r.kind === restriction.kind && r.value === restriction.value);
      return exists
        ? current.filter((r) => !(r.kind === restriction.kind && r.value === restriction.value))
        : [...current, restriction];
    });
  }
  function addExtraDomain(): void {
    const value = extraDomain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (value.length < 3 || !value.includes('.')) { setError('Enter a valid domain, e.g. example.com'); return; }
    if (!extraDomains.includes(value)) setExtraDomains((current) => [...current, value]);
    setExtraDomain('');
    setError('');
  }


  function buildExtraRestrictions(): SessionRestriction[] {
    const chosen = aiRestrictions.filter((r) =>
      recommendedPool.some((p) => p.kind === r.kind && p.value === r.value),
    );
    return [
      ...chosen.map((r) => ({ kind: r.kind, value: r.value, label: r.label, source: 'ai_recommended' as const, effect: 'block' as const })),
      ...extraDomains.map((d) => ({ kind: 'domain' as const, value: d, label: d, source: 'manual' as const, effect: 'block' as const })),
    ];
  }

  function buildLearningResources(): PrepareStudySessionRequest['learningResources'] {
    return learningResourcesInput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 50)
      .map((entry) => ({ value: entry, label: '' }));
  }

  async function prepare(): Promise<void> {
    if (!extension) { setError('Register the FocusGuard extension before starting a session.'); return; }
    if (!objectiveId && !understanding) { setError('Understand your objective first.'); return; }
    if (!durationValid) { setError(`Enter a duration between ${MIN_DURATION_MINUTES} and ${MAX_DURATION_MINUTES} minutes.`); return; }
    if (!maxDurationValid) { setError('The maximum duration must be at least the session duration.'); return; }
    setBusy(true);
    setError('');
    try {
      const body: PrepareStudySessionRequest = {
        ...(objectiveId ? { objectiveId } : { understanding: understanding! }),
        ...(strategy ? { strategy } : {}),
        saveObjective: objectiveId ? false : saveObjective,
        durationMinutes,
        completionMode,
        ...(completionMode !== 'fixed_duration' ? { maxDurationMinutes } : {}),
        strictness,
        restrictionIds: selectedRuleIds,
        extraRestrictions: buildExtraRestrictions(),
        learningResources: buildLearningResources(),
        breakPlan,
        deviceId: extension.id,
      };
      const response = await apiRequest<PrepareStudySessionResponse>('/study/sessions/prepare', {
        method: 'POST', body, idempotencyKey: crypto.randomUUID(),
      });
      setPreview(response);
      setStep(4);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not prepare the study session.');
    } finally {
      setBusy(false);
    }
  }

  async function commit(): Promise<void> {
    if (!preview) return;
    setBusy(true);
    setError('');
    try {
      await submitAndClearStudyDraft(browserStorage(), userId, async () => {
        const result = await apiRequest<StartSessionResponse>(`/sessions/${preview.session.id}/start`, {
          method: 'POST', idempotencyKey: crypto.randomUUID(),
        });
        completedRef.current = true;
        pendingSaveRef.current = false;
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        return result;
      });
      router.push(`/sessions/${preview.session.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start the study session.');
      setBusy(false);
    }
  }

  if (loading) return <div className="empty"><span className="spinner" aria-label="Loading" /></div>;

  if (!extension) {
    return (
      <div className="stack">
        <h1>Study Focus Mode</h1>
        <div className="card empty">
          <p>No browser extension is registered yet.</p>
          <p className="hint">Install the extension and sign in once, then return here.</p>
          <Link href="/settings" className="button sm mt">View devices in settings</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="row between">
        <div>
          <h1>Study Focus Mode</h1>
          <p className="muted">Describe what you are studying. The AI shapes a plan and restrictions; you stay in control.</p>
        </div>
        <div className="row" style={{ gap: 10 }}>
          {saveStatusLabel && (
            <span
              role="status"
              aria-live="polite"
              className={saveStatus === 'error' ? 'error-text small' : 'hint small'}
              style={{ margin: 0 }}
            >
              {saveStatusLabel}
            </span>
          )}
          {(draftExists || draftHasContent) && (
            <button
              type="button"
              className="button ghost sm"
              onClick={() => setConfirmDiscard(true)}
              disabled={busy || confirmDiscard}
            >
              Discard draft
            </button>
          )}
          <span className="pill">{`Step ${step} of 4`}</span>
        </div>
      </div>

      {error && <p className="error-text">{error}</p>}

      {confirmDiscard && (
        <div className="card" role="alertdialog" aria-labelledby="discardDraftTitle">
          <strong id="discardDraftTitle">Discard this draft?</strong>
          <p className="hint">Your study plan setup will be cleared from this browser. Saved objectives, restrictions and sessions are not affected.</p>
          <div className="row">
            <button type="button" className="button ghost" onClick={() => setConfirmDiscard(false)}>Keep editing</button>
            <button type="button" className="button danger" onClick={discardDraft}>Discard draft</button>
          </div>
        </div>
      )}

      <div className="card">
        {step === 1 && (
          <div className="stack">
            <h2>What are you studying?</h2>
            <p className="hint">Write it in your own words. Example: “I need to study Database Management. I want to understand database normalization, learn 1NF, 2NF and 3NF, and practise SQL. My examination is in two days.”</p>
            {objectives.length > 0 && (
              <div className="field">
                <label htmlFor="savedObjective">Resume a saved objective (optional)</label>
                <select id="savedObjective" value={objectiveId} onChange={(e) => {
                  const found = objectives.find((o) => o.id === e.target.value);
                  if (found) applyObjective(found); else setObjectiveId('');
                }}>
                  <option value="">New study objective</option>
                  {objectives.map((o) => <option key={o.id} value={o.id}>{o.subject}: {o.topic}</option>)}
                </select>
              </div>
            )}
            <div className="field">
              <label htmlFor="naturalLanguage">Study objective</label>
              <textarea id="naturalLanguage" value={naturalLanguage} onChange={(e) => setNaturalLanguage(e.target.value)} rows={5} maxLength={4000} placeholder="Describe your subject, what you want to learn, and any deadline." />
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="subject">Subject (optional)</label>
                <input id="subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={120} placeholder="e.g. Database Management" />
              </div>
              <div className="field">
                <label htmlFor="topic">Topic (optional)</label>
                <input id="topic" value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={160} placeholder="e.g. Normalization" />
              </div>
              <div className="field">
                <label htmlFor="deadline">Deadline (optional)</label>
                <input id="deadline" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="priority">Priority (optional)</label>
                <select id="priority" value={priority} onChange={(e) => setPriority(e.target.value as GoalPriority | '')}>
                  <option value="">Let the AI decide</option>
                  {GOAL_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="availableMinutes">Study minutes available per day</label>
              <input id="availableMinutes" type="number" min={15} max={1440} value={availableMinutesPerDay} onChange={(e) => setAvailableMinutesPerDay(Number(e.target.value))} />
            </div>
            <div className="row">
              <button className="button primary" type="button" onClick={() => void understand()} disabled={busy || naturalLanguage.trim().length < 10}>
                {busy ? 'Understanding...' : 'Understand my objective'}
              </button>
            </div>
          </div>
        )}

        {step === 2 && understanding && (
          <div className="stack">
            <div className="row between">
              <h2>Study understanding</h2>
              <span className={`pill ${understandingDegraded ? 'warn' : 'ok'}`}>{understanding.source === 'llm' ? 'AI model' : 'Deterministic'}</span>
            </div>
            {understandingDegraded && (
              <div className="card">
                <strong>Heuristic result</strong>
                <p className="hint small">No AI provider produced this analysis; it is topic-based and may be less specific.</p>
              </div>
            )}
            <div className="grid grid-2">
              <div>
                <p className="label faint small">Subject</p>
                <strong>{understanding.subject}</strong>
              </div>
              <div>
                <p className="label faint small">Topic</p>
                <strong>{understanding.topic}</strong>
              </div>
              <div>
                <p className="label faint small">Priority</p>
                <p className="small">{understanding.priority}</p>
              </div>
              <div>
                <p className="label faint small">Deadline</p>
                <p className="small">{understanding.deadlineAt ? new Date(understanding.deadlineAt).toLocaleString() : 'None set'}</p>
              </div>
            </div>
            <div>
              <p className="label faint small">Learning objectives</p>
              <ul className="muted small">{understanding.learningObjectives.map((o) => <li key={o}>{o}</li>)}</ul>
            </div>
            {understanding.relevantCategories.length > 0 && (
              <div>
                <p className="label faint small">Relevant categories</p>
                <div className="chips">{understanding.relevantCategories.map((c) => <span key={c} className="pill">{c}</span>)}</div>
              </div>
            )}
            {understanding.recommendedRestrictions.length > 0 && (
              <div>
                <p className="label faint small">AI-recommended restrictions (applied to this session only)</p>
                <div className="chips">
                  {understanding.recommendedRestrictions.map((r) => (
                    <span key={`${r.kind}:${r.value}`} className="pill danger" title={r.reason}>{r.label}</span>
                  ))}
                </div>
              </div>
            )}
            {understanding.potentialDistractions.length > 0 && (
              <div>
                <p className="label faint small">Potential distractions</p>
                <ul className="muted small">{understanding.potentialDistractions.map((d) => <li key={d}>{d}</li>)}</ul>
              </div>
            )}
            {understandingWarnings.length > 0 && (
              <div className="card">
                <strong>Notes</strong>
                <ul className="muted small">{understandingWarnings.map((w) => <li key={w}>{w}</li>)}</ul>
              </div>
            )}
            <div className="row">
              <button className="button ghost" type="button" onClick={() => setStep(1)}>Back</button>
              <button className="button primary" type="button" onClick={() => void generateStrategy()} disabled={busy}>
                {busy ? 'Planning...' : 'Generate study strategy'}
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="stack">
            <h2>Review the plan and set restrictions</h2>
            {strategy && (
              <div className="card">
                <div className="row between">
                  <strong>Study strategy</strong>
                  <span className={`pill ${strategyDegraded ? 'warn' : 'ok'}`}>{strategy.source === 'llm' ? 'AI model' : 'Deterministic'}</span>
                </div>
                <p className="small">{strategy.summary}</p>
                <p className="hint small">{strategy.focusSessionMinutes} min focus blocks · {strategy.sessionsPerDay}/day · {strategy.suggestedBreakMinutes} min breaks</p>
                <ul className="muted small">{strategy.activities.map((a) => <li key={a.title}><strong>{a.title}</strong> ({a.estimatedMinutes}m): {a.description}</li>)}</ul>
                {strategy.resources.length > 0 && (
                  <div>
                    <p className="label faint small">Suggested resources</p>
                    <ul className="muted small">
                      {strategy.resources.map((r) => (
                        <li key={r.title}>{r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> : r.title} <span className="faint">· {r.kind}</span></li>
                      ))}
                    </ul>
                  </div>
                )}
                {strategyWarnings.length > 0 && (
                  <ul className="muted small">{strategyWarnings.map((w) => <li key={w}>{w}</li>)}</ul>
                )}
                {strategy.warnings.length > 0 && (
                  <ul className="muted small">{strategy.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
                )}
                <p className="hint">The order is a suggestion, not a requirement. A completed timer is not proof of learning.</p>
              </div>
            )}

            <div className="field">
              <label>Focus duration</label>
              <div className="chips">
                {PRESET_DURATIONS.map((minutes) => (
                  <button key={minutes} type="button" className={`chip ${durationMinutes === minutes ? 'selected' : ''}`} aria-pressed={durationMinutes === minutes} onClick={() => setDuration(minutes)}>{minutes} min</button>
                ))}
              </div>
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="customDuration">Custom duration (minutes)</label>
                <input id="customDuration" type="number" min={MIN_DURATION_MINUTES} max={MAX_DURATION_MINUTES} value={customDuration} onChange={(e) => onCustomDuration(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="completionMode">Completion condition</label>
                <select id="completionMode" value={completionMode} onChange={(e) => setCompletionMode(e.target.value as CompletionMode)}>
                  {COMPLETION_MODES.map((mode) => <option key={mode} value={mode}>{COMPLETION_MODE_LABELS[mode]}</option>)}
                </select>
                <p className="hint small">{COMPLETION_MODE_DESCRIPTIONS[completionMode]}</p>
              </div>
            </div>
            {completionMode !== 'fixed_duration' && (
              <div className="field">
                <label htmlFor="maxDuration">Maximum duration (minutes, hard cap)</label>
                <input id="maxDuration" type="number" min={durationMinutes} max={MAX_DURATION_MINUTES} value={maxDurationMinutes} onChange={(e) => setMaxDurationMinutes(Number(e.target.value))} />
                <p className="hint small">Restrictions are released no later than this, even if you never report the objective done.</p>
              </div>
            )}
            <div className="field">
              <label htmlFor="strictness">Mode</label>
              <select id="strictness" value={strictness} onChange={(e) => setStrictness(e.target.value as 'normal' | 'strict')}>
                <option value="strict">Strict - no pausing or shortening once you start</option>
                <option value="normal">Normal - your blocked sites stay closed until the end</option>
              </select>
            </div>
            <div className="field">
              <label>Breaks</label>
              <div className="chips" role="radiogroup" aria-label="Breaks">
                {[null, ...BREAK_PRESETS].map((plan) => {
                  const on = (plan?.focusMinutes ?? 0) === (breakPlan?.focusMinutes ?? 0);
                  return (
                    <button key={plan?.focusMinutes ?? 'none'} type="button" className={`chip ${on ? 'selected' : ''}`} aria-pressed={on} onClick={() => setBreakPlan(plan)}>
                      {breakPlanLabel(plan)}
                    </button>
                  );
                })}
              </div>
              <p className="hint small">Chosen now and fixed once you start. Your blocked sites open during a break and close again by themselves.</p>
            </div>

            <div>
              <p className="label faint small">AI-recommended restrictions for this session</p>
              {recommendedPool.length === 0 ? (
                <p className="muted small">None recommended. The classifier will still evaluate activity against your objective.</p>
              ) : (
                <div className="chips">
                  {recommendedPool.map((r) => {
                    const active = aiRestrictions.some((x) => x.kind === r.kind && x.value === r.value);
                    return (
                      <button key={`${r.kind}:${r.value}`} type="button" className={`chip ${active ? 'selected' : ''}`} aria-pressed={active} onClick={() => toggleAiRestriction(r)} title={r.reason}>
                        {r.label}{active ? ' ✓' : ''}
                      </button>
                    );
                  })}
                </div>
              )}
              <p className="hint small">These apply only until this session ends and are then removed automatically.</p>
            </div>

            <div>
              <p className="label faint small">Your saved restrictions (always take priority)</p>
              {restrictions.length === 0 ? (
                <div className="empty">
                  <p>No saved restrictions.</p>
                  <Link href="/restrictions" className="button sm mt">Add restrictions</Link>
                </div>
              ) : (
                <div className="chips">
                  {restrictions.map((restriction) => {
                    const active = selectedRuleIds.includes(restriction.id);
                    const label = restriction.kind === 'category'
                      ? CATEGORY_LABELS[restriction.value as keyof typeof CATEGORY_LABELS] ?? restriction.value
                      : restriction.value;
                    return (
                      <button key={restriction.id} type="button" className={`chip ${active ? 'selected' : ''}`} aria-pressed={active} onClick={() => toggleRule(restriction.id)}>
                        {label}{active ? ' ✓' : ''}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="field">
              <label htmlFor="extraDomain">Add a website to block</label>
              <div className="row">
                <input id="extraDomain" value={extraDomain} onChange={(e) => setExtraDomain(e.target.value)} maxLength={500} placeholder="e.g. example.com" />
                <button className="button" type="button" onClick={addExtraDomain}>Add</button>
              </div>
              {extraDomains.length > 0 && (
                <div className="chips mt">
                  {extraDomains.map((d) => (
                    <span key={d} className="chip">{d}<span className="remove" role="button" tabIndex={0} onClick={() => setExtraDomains((c) => c.filter((x) => x !== d))} onKeyDown={(e) => { if (e.key === 'Enter') setExtraDomains((c) => c.filter((x) => x !== d)); }}>×</span></span>
                  ))}
                </div>
              )}
            </div>

            <div className="field">
              <label htmlFor="learningResources">Learning resources (optional)</label>
              <textarea
                id="learningResources"
                rows={3}
                maxLength={4000}
                value={learningResourcesInput}
                onChange={(e) => setLearningResourcesInput(e.target.value)}
                placeholder={'One site or page link per line, e.g.\nkhanacademy.org\nhttps://www.youtube.com/watch?v=...'}
              />
              <p className="hint small">Allowed for this session only. Add a full page link to allow just that page on a shared platform; a bare domain allows that site. Your manual and AI-recommended restrictions always stay closed.</p>
            </div>

            {!objectiveId && (
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={saveObjective} onChange={(e) => setSaveObjective(e.target.checked)} />
                <span className="small">Save this as a reusable study objective</span>
              </label>
            )}

            <div className="row">
              <button className="button ghost" type="button" onClick={() => setStep(strategy ? 2 : 1)}>Back</button>
              <button className="button primary" type="button" onClick={() => void prepare()} disabled={busy || !durationValid || !maxDurationValid}>
                {busy ? 'Preparing...' : 'Review commitment'}
              </button>
            </div>
          </div>
        )}

        {step === 4 && preview && (
          <div className="stack">
            <h2>Review your commitment</h2>
            <div className="grid grid-2">
              <div>
                <p className="label faint small">Objective</p>
                <strong>{preview.understanding ? `${preview.understanding.subject}: ${preview.understanding.topic}` : preview.session.goalTitle}</strong>
                {preview.understanding && <ul className="muted small">{preview.understanding.learningObjectives.map((o) => <li key={o}>{o}</li>)}</ul>}
              </div>
              <div>
                <p className="label faint small">Session</p>
                <p className="small">{preview.session.durationMinutes} minutes · <span className="pill strict">{strictnessLabel(preview.session.strictness)}</span></p>
                <p className="hint small">{breakPlanLabel(preview.session.breakPlan)}</p>
                <p className="small">{COMPLETION_MODE_LABELS[preview.session.completionMode]}{preview.session.maxDurationMinutes ? ` · capped at ${preview.session.maxDurationMinutes} min` : ''}</p>
                <p className="hint">Prepared {new Date(preview.session.createdAt).toLocaleTimeString()}. The server controls the end time.</p>
              </div>
            </div>
            <div>
              <p className="label faint small">Restrictions ({preview.appliedRestrictions.length})</p>
              {preview.appliedRestrictions.length === 0 && selectedRuleIds.length === 0 ? (
                <p className="muted small">None. Activity-aware classification will still apply.</p>
              ) : (
                <div className="chips">
                  {preview.appliedRestrictions.map((r) => <span key={`${r.kind}:${r.value}`} className="pill">{r.label || r.value}</span>)}
                </div>
              )}
              {selectedRuleIds.length > 0 && <p className="hint small">{selectedRuleIds.length} saved restriction(s) also enforced for this session.</p>}
            </div>
            {preview.learningResources.length > 0 && (
              <div>
                <p className="label faint small">Learning resources for this session ({preview.learningResources.length})</p>
                <div className="chips">
                  {preview.learningResources.map((r) => (
                    <span key={`${r.kind}:${r.value}`} className="pill ok">{r.label || r.value}</span>
                  ))}
                </div>
              </div>
            )}
            <div className="card">
              <strong>Before you commit</strong>
              <ul className="muted small">{preview.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              <ul className="muted small">
                <li>Strict sessions cannot be paused or shortened once you start. If something real comes up you can still stop, with a reason and a short wait.</li>
                <li>Sites you chose to block stay closed. The AI never reopens them.</li>
                <li>Everything opens again by itself when the session’s completion condition is met.</li>
              </ul>
            </div>
            {error && <p className="error-text">{error}</p>}
            <div className="row">
              <button className="button ghost" type="button" onClick={() => setStep(3)} disabled={busy}>Back</button>
              <button className="button primary" type="button" onClick={() => void commit()} disabled={busy}>{busy ? 'Starting...' : 'Start session'}</button>
            </div>
          </div>
        )}
      </div>

      <p className="hint">Enforced by <strong>{extension.name}</strong> · last seen {extension.lastSeenAt ? new Date(extension.lastSeenAt).toLocaleString() : 'never'}</p>
    </div>
  );
}
