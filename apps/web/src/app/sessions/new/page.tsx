'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type {
  ActivityType,
  Device,
  FocusPlan,
  Goal,
  PrepareSessionRequest,
  PrepareSessionResponse,
  Restriction,
  StartSessionResponse,
} from '@focusguard/contracts';
import {
  BREAK_PRESETS,
  CATEGORY_LABELS,
  MAX_DURATION_MINUTES,
  MIN_DURATION_MINUTES,
  breakPlanLabel,
  type BreakPlan,
} from '@focusguard/contracts';
import { apiRequest, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { restrictionLabel, strictnessLabel } from '@/lib/labels';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';
import { useActiveSessionRedirect } from '@/lib/use-active-session';
import {
  DEFAULT_SESSION_DRAFT_STATE,
  clearSessionDraft,
  hasSessionDraftContent,
  loadSessionDraft,
  saveSessionDraft,
  submitAndClearSessionDraft,
  type SessionDraftState,
  type SessionStep,
} from '@/lib/session-draft';

const DURATIONS = [15, 25, 30, 45, 50, 60, 90, 120];
const DRAFT_SAVE_DELAY_MS = 500;

function parseLearningResources(value: string): PrepareSessionRequest['learningResources'] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 50)
    .map((entry) => ({ value: entry, label: '' }));
}
const ACTIVITIES: Array<{ type: ActivityType; label: string; hint: string }> = [
  { type: 'study', label: 'Study', hint: 'Learn, revise, or prepare for exams.' },
  { type: 'coding', label: 'Coding', hint: 'Build, debug, or ship code.' },
  { type: 'writing', label: 'Writing', hint: 'Draft, edit, or document work.' },
  { type: 'reading', label: 'Reading', hint: 'Read papers, docs, or books.' },
  { type: 'research', label: 'Research', hint: 'Investigate sources and collect notes.' },
  { type: 'design', label: 'Design', hint: 'Create visuals, UI, or product concepts.' },
  { type: 'meeting', label: 'Meeting prep', hint: 'Prepare agenda, notes, or follow-ups.' },
  { type: 'admin', label: 'Admin', hint: 'Email, planning, and operations.' },
  { type: 'creative', label: 'Creative', hint: 'Make something original.' },
  { type: 'custom', label: 'Custom', hint: 'Define your own focus activity.' },
];

type Step = SessionStep;
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export default function NewSessionPage() {
  const authed = useRequireAuth();
  const { user } = useAuth();
  // Returning to Start Session while a session is active resumes the original
  // session instead of showing the setup wizard or creating a duplicate. The
  // draft stays saved.
  const checkingActive = useActiveSessionRedirect(Boolean(authed && user));
  if (!authed || !user || checkingActive) return <AuthLoading />;
  return <SessionSetup key={user.id} userId={user.id} />;
}

function SessionSetup({ userId }: { userId: string }) {
  const router = useRouter();

  const [goals, setGoals] = useState<Goal[]>([]);
  const [restrictions, setRestrictions] = useState<Restriction[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  const [plan, setPlan] = useState<FocusPlan | null>(null);

  const [step, setStep] = useState<Step>(1);
  const [goalId, setGoalId] = useState('');
  const [activityType, setActivityType] = useState<ActivityType>('study');
  const [activityTitle, setActivityTitle] = useState('');
  const [activityDescription, setActivityDescription] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(50);
  const [customDuration, setCustomDuration] = useState('50');
  const [strictness, setStrictness] = useState<'normal' | 'strict'>('strict');
  const [breakPlan, setBreakPlan] = useState<BreakPlan | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [learningResourcesInput, setLearningResourcesInput] = useState('');
  const [preview, setPreview] = useState<PrepareSessionResponse | null>(null);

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
  const latestDraftRef = useRef<SessionDraftState>({ ...DEFAULT_SESSION_DRAFT_STATE });

  const draftState = useMemo<SessionDraftState>(() => ({
    step,
    goalId,
    activityType,
    activityTitle,
    activityDescription,
    durationMinutes,
    customDuration,
    strictness,
    breakPlan,
    selected,
    learningResourcesInput,
    plan,
    preview,
  }), [
    step,
    goalId,
    activityType,
    activityTitle,
    activityDescription,
    durationMinutes,
    customDuration,
    strictness,
    breakPlan,
    selected,
    learningResourcesInput,
    plan,
    preview,
  ]);
  latestDraftRef.current = draftState;

  function applyDraftState(draft: SessionDraftState): void {
    setStep(draft.step);
    setGoalId(draft.goalId);
    setActivityType(draft.activityType);
    setActivityTitle(draft.activityTitle);
    setActivityDescription(draft.activityDescription);
    setDurationMinutes(draft.durationMinutes);
    setCustomDuration(draft.customDuration);
    setStrictness(draft.strictness);
    setBreakPlan(draft.breakPlan);
    setSelected(draft.selected);
    setLearningResourcesInput(draft.learningResourcesInput);
    setPlan(draft.plan);
    setPreview(draft.preview);
  }

  function resetDraftState(): void {
    applyDraftState({
      ...DEFAULT_SESSION_DRAFT_STATE,
      selected: restrictions.map((restriction) => restriction.id),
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
    clearSessionDraft(browserStorage(), userId);
    setConfirmDiscard(false);
    setDraftExists(false);
    setSaveStatus('idle');
    setError('');
    resetDraftState();
  }

  // Restore the authenticated user's draft once on mount. The component is
  // keyed by user id, so switching users mounts a fresh instance and never
  // sees another account's draft.
  useEffect(() => {
    const storage = browserStorage();
    const saved = storage ? loadSessionDraft(storage, userId) : null;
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
    if (!hasSessionDraftContent(draftState) && !draftExistsRef.current) return;

    setSaveStatus('saving');
    pendingSaveRef.current = true;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const storage = browserStorage();
      const ok = storage ? saveSessionDraft(storage, userId, latestDraftRef.current) : false;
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
      const ok = storage ? saveSessionDraft(storage, userId, latestDraftRef.current) : false;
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
      const [g, r, d] = await Promise.all([
        apiRequest<{ goals: Goal[] }>('/goals'),
        apiRequest<{ restrictions: Restriction[] }>('/restrictions'),
        apiRequest<{ devices: Device[] }>('/devices'),
      ]);
      setGoals(g.goals);
      setRestrictions(r.restrictions);
      // Saved restrictions are the user's standing blocks, so include them in
      // every session by default. They can still be deselected in step 3.
      // A restored draft keeps its own selections.
      if (!restoredDraftRef.current) {
        setSelected(r.restrictions.map((restriction) => restriction.id));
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
  const selectedGoal = useMemo(() => goals.find((g) => g.id === goalId) ?? null, [goals, goalId]);

  const draftHasContent = hasSessionDraftContent(draftState);
  const saveStatusLabel =
    saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved' : saveStatus === 'error' ? 'Unable to save' : '';

  function setDuration(value: number) { setDurationMinutes(value); setCustomDuration(String(value)); }
  function onCustomDuration(value: string) {
    setCustomDuration(value);
    const parsed = Number(value);
    if (Number.isInteger(parsed)) setDurationMinutes(parsed);
  }

  const canContinueActivity = activityTitle.trim().length >= 2;
  const durationValid = Number.isInteger(durationMinutes) && durationMinutes >= MIN_DURATION_MINUTES && durationMinutes <= MAX_DURATION_MINUTES;

  async function generatePlan(): Promise<void> {
    if (!canContinueActivity) return;
    setPlanBusy(true);
    setError('');
    try {
      const result = await apiRequest<FocusPlan>('/goals/plan', {
        method: 'POST',
        body: {
          ...(goalId ? { goalId } : {}),
          title: activityTitle.trim(),
          description: activityDescription.trim() || selectedGoal?.description || activityTitle.trim(),
          expectedOutcome: selectedGoal?.expectedOutcome ?? '',
          deadlineAt: selectedGoal?.deadlineAt ?? null,
          priority: selectedGoal?.priority ?? 'medium',
          availableMinutesPerDay: 120,
        },
      });
      setPlan(result);
      setDuration(result.recommendedSessionMinutes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not generate focus plan.');
    } finally {
      setPlanBusy(false);
    }
  }

  async function prepare(): Promise<void> {
    if (!extension) { setError('Register the FocusGuard extension before starting a session.'); return; }
    if (!canContinueActivity || !durationValid) { setError(`Enter an activity and a duration between ${MIN_DURATION_MINUTES} and ${MAX_DURATION_MINUTES} minutes.`); return; }
    setError('');
    setBusy(true);
    try {
      const body: PrepareSessionRequest = {
        ...(goalId ? { goalId } : {}),
        activity: { type: activityType, title: activityTitle.trim(), description: activityDescription.trim() },
        durationMinutes,
        strictness,
        restrictionIds: selected,
        extraRestrictions: [],
        learningResources: parseLearningResources(learningResourcesInput),
        completionMode: 'fixed_duration',
        breakPlan,
        deviceId: extension.id,
      };
      const response = await apiRequest<PrepareSessionResponse>('/sessions/prepare', {
        method: 'POST', body, idempotencyKey: crypto.randomUUID(),
      });
      setPreview(response);
      setStep(4);
      // Persist the review step immediately so a refresh right after preparing
      // restores it even before the debounced autosave fires.
      const storage = browserStorage();
      const nextDraft: SessionDraftState = { ...latestDraftRef.current, step: 4, preview: response };
      const ok = storage ? saveSessionDraft(storage, userId, nextDraft) : false;
      if (ok) {
        draftExistsRef.current = true;
        setDraftExists(true);
        setSaveStatus('saved');
      } else {
        setSaveStatus('error');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not prepare the session.');
    } finally {
      setBusy(false);
    }
  }

  async function commit(): Promise<void> {
    if (!preview) return;
    setError('');
    setBusy(true);
    try {
      await submitAndClearSessionDraft(browserStorage(), userId, async () => {
        const result = await apiRequest<StartSessionResponse>(`/sessions/${preview.session.id}/start`, {
          method: 'POST',
          idempotencyKey: crypto.randomUUID(),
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
      setError(err instanceof ApiError ? err.message : 'Could not start the session.');
      setBusy(false);
    }
  }

  function toggleRestriction(id: string): void {
    setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  }

  if (!draftHydrated || loading) return <div className="empty"><span className="spinner" aria-label="Loading" /></div>;

  if (!extension) {
    return (
      <div className="stack">
        <h1>Start a focus session</h1>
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
          <h1>Start a focus session</h1>
          <p className="muted">Pick what you are working on and for how long. You set the rules now, and everything opens again by itself at the end.</p>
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
          <span className="pill" style={{ textTransform: 'none' }}>{`Step ${step} of 4`}</span>
        </div>
      </div>

      {error && <p className="error-text">{error}</p>}

      {confirmDiscard && (
        <div className="card" role="alertdialog" aria-labelledby="discardSessionDraftTitle">
          <strong id="discardSessionDraftTitle">Discard this draft?</strong>
          <p className="hint">Your session setup will be cleared from this browser. Saved goals, restrictions and sessions are not affected.</p>
          <div className="row">
            <button type="button" className="button ghost" onClick={() => setConfirmDiscard(false)}>Keep editing</button>
            <button type="button" className="button danger" onClick={discardDraft}>Discard draft</button>
          </div>
        </div>
      )}

      <div className="card">
        {step === 1 && (
          <div className="stack">
            <h2>What are you doing?</h2>
            <p className="hint">FocusGuard uses this activity to judge whether pages are relevant during the session.</p>
            {goals.length > 0 && (
              <div className="field">
                <label htmlFor="goalId">Link to goal (optional)</label>
                <select id="goalId" value={goalId} onChange={(e) => {
                  const id = e.target.value;
                  setGoalId(id);
                  const g = goals.find((x) => x.id === id);
                  if (g) { setActivityTitle(g.title); setActivityDescription(g.description); }
                }}>
                  <option value="">No linked goal</option>
                  {goals.map((g) => <option key={g.id} value={g.id}>{g.title} ({g.priority})</option>)}
                </select>
                {selectedGoal?.deadlineAt && <p className="hint small">Deadline: {new Date(selectedGoal.deadlineAt).toLocaleString()}</p>}
              </div>
            )}
            <div className="chips" role="radiogroup" aria-label="Activity type">
              {ACTIVITIES.map((item) => (
                <button key={item.type} type="button" className={`chip ${activityType === item.type ? 'selected' : ''}`} aria-pressed={activityType === item.type} onClick={() => setActivityType(item.type)}>{item.label}</button>
              ))}
            </div>
            <p className="hint small">{ACTIVITIES.find((a) => a.type === activityType)?.hint}</p>
            <div className="field">
              <label htmlFor="activityTitle">Activity title</label>
              <input id="activityTitle" value={activityTitle} onChange={(e) => setActivityTitle(e.target.value)} placeholder="e.g. Study for biology exam" maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="activityDescription">Task description (optional)</label>
              <textarea id="activityDescription" value={activityDescription} onChange={(e) => setActivityDescription(e.target.value)} placeholder="What should count as relevant?" maxLength={2000} rows={4} />
            </div>
            <div className="row">
              <button className="button ghost" type="button" onClick={() => void generatePlan()} disabled={!canContinueActivity || planBusy}>{planBusy ? 'Planning...' : 'Generate focus plan'}</button>
              <button className="button primary" type="button" disabled={!canContinueActivity} onClick={() => setStep(2)}>Continue</button>
            </div>
            {plan && (
              <div className="card">
                <strong>Suggested plan</strong>
                <p className="small">{plan.summary}</p>
                <p className="hint small">{plan.recommendedSessionMinutes} min sessions, {plan.recommendedSessionsPerDay}/day, {plan.suggestedBreakMinutes} min breaks.</p>
                <ul className="muted small">{plan.taskBreakdown.map((s) => <li key={s.title}><strong>{s.title}</strong> ({s.estimatedMinutes}m): {s.description}</li>)}</ul>
                {plan.warnings.length > 0 && <ul className="muted small">{plan.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="stack">
            <h2>How long, and how firm?</h2>
            <div className="field">
              <label>Duration</label>
              <div className="chips">
                {DURATIONS.map((minutes) => (
                  <button key={minutes} type="button" className={`chip ${durationMinutes === minutes ? 'selected' : ''}`} aria-pressed={durationMinutes === minutes} onClick={() => setDuration(minutes)}>{minutes} min</button>
                ))}
              </div>
            </div>
            <div className="field">
              <label htmlFor="customDuration">Custom duration (minutes)</label>
              <input id="customDuration" type="number" min={MIN_DURATION_MINUTES} max={MAX_DURATION_MINUTES} value={customDuration} onChange={(e) => onCustomDuration(e.target.value)} />
              <p className="hint small">{MIN_DURATION_MINUTES}-{MAX_DURATION_MINUTES} minutes.</p>
            </div>
            <div className="field">
              <label htmlFor="strictness">Mode</label>
              <select id="strictness" value={strictness} onChange={(e) => setStrictness(e.target.value as 'normal' | 'strict')}>
                <option value="normal">Normal - manual blocks still apply</option>
                <option value="strict">Strict - no pausing or shortening once you start</option>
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
            {strictness === 'strict' ? (
              <div className="card">
                <strong>What strict means</strong>
                <ul className="muted small">
                  <li>Once you start there is no pausing or shortening. That is what makes it hold when your willpower dips.</li>
                  <li>Closing the browser does not end the session, and the end time cannot be moved.</li>
                  <li>If something real comes up you can still stop: give a reason and wait a short while.</li>
                </ul>
              </div>
            ) : <p className="hint">Normal still keeps your blocked sites closed until the end time.</p>}
            <div className="row">
              <button className="button ghost" type="button" onClick={() => setStep(1)}>Back</button>
              <button className="button primary" type="button" disabled={!durationValid} onClick={() => setStep(3)}>Continue</button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="stack">
            <h2>What should stay closed?</h2>
            <p className="hint">Sites you choose here stay closed for the session, and the AI never reopens them. Everything else is judged against what you are working on.</p>
            {restrictions.length === 0 ? (
              <div className="empty">
                <p>No saved restrictions.</p>
                <p className="hint">You can still start; activity-aware classification will still apply.</p>
                <Link href="/restrictions" className="button sm mt">Add restrictions</Link>
              </div>
            ) : (
              <div className="chips">
                {restrictions.map((restriction) => {
                  const active = selected.includes(restriction.id);
                  const label = restriction.kind === 'category' ? CATEGORY_LABELS[restriction.value as keyof typeof CATEGORY_LABELS] ?? restriction.value : restriction.value;
                  return (
                    <button key={restriction.id} type="button" className={`chip ${active ? 'selected' : ''}`} aria-pressed={active} onClick={() => toggleRestriction(restriction.id)}>
                      {label}{active ? ' ✓' : ''}
                    </button>
                  );
                })}
              </div>
            )}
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
              <p className="hint small">Allowed for this session only. Add a full page link to allow just that page on a shared platform; a bare domain allows that site. Your manual restrictions always stay closed.</p>
            </div>
            <div className="row">
              <button className="button ghost" type="button" onClick={() => setStep(2)}>Back</button>
              <button className="button primary" type="button" onClick={() => void prepare()} disabled={busy || !durationValid}>{busy ? 'Preparing...' : 'Review commitment'}</button>
            </div>
          </div>
        )}

        {step === 4 && preview && (
          <div className="stack">
            <h2>Review your commitment</h2>
            <div className="grid grid-2">
              <div>
                <p className="label faint small">Activity</p>
                <strong>{preview.preview.activityTitle ?? preview.preview.goalTitle}</strong>
                <p className="muted small">{preview.preview.activityDescription ?? preview.preview.goalDescription}</p>
                {preview.preview.expectedOutcome && <p className="hint small">Expected outcome: {preview.preview.expectedOutcome}</p>}
              </div>
              <div>
                <p className="label faint small">Session</p>
                <p className="small">{preview.preview.durationMinutes} minutes • <span className="pill strict">{strictnessLabel(preview.preview.strictness)}</span></p>
                <p className="hint small">{breakPlanLabel(preview.session.breakPlan)}</p>
                <p className="hint">Starts {new Date(preview.preview.startAt).toLocaleTimeString()} • ends {new Date(preview.preview.expectedEndAt).toLocaleTimeString()}</p>
              </div>
            </div>
            <div>
              <p className="label faint small">Restrictions</p>
              {preview.preview.restrictions.length === 0 ? <p className="muted small">None. Activity-aware classification will still apply.</p> : (
                <div className="chips">{preview.preview.restrictions.map((r) => <span key={`${r.kind}:${r.value}`} className="pill">{restrictionLabel(r.kind, r.value, r.label)}</span>)}</div>
              )}
            </div>
            {preview.preview.learningResources.length > 0 && (
              <div>
                <p className="label faint small">Learning resources for this session</p>
                <div className="chips">
                  {preview.preview.learningResources.map((r) => (
                    <span key={`${r.kind}:${r.value}`} className="pill ok">{r.label || r.value}</span>
                  ))}
                </div>
              </div>
            )}
            <div className="card">
              <strong>Before you commit</strong>
              <ul className="muted small">{preview.preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
            </div>
            {error && <p className="error-text">{error}</p>}
            <div className="row">
              <button className="button ghost" type="button" onClick={() => setStep(3)} disabled={busy}>Back</button>
              <button className="button primary" type="button" onClick={() => void commit()} disabled={busy}>{busy ? 'Starting...' : 'Start session'}</button>
            </div>
          </div>
        )}
      </div>

      <p className="hint">Session enforced by <strong>{extension.name}</strong> • last seen {extension.lastSeenAt ? new Date(extension.lastSeenAt).toLocaleString() : 'never'}</p>
    </div>
  );
}
