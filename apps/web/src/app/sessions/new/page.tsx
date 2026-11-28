'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type {
  Device,
  Goal,
  PrepareSessionRequest,
  PrepareSessionResponse,
  Restriction,
  StartSessionResponse,
} from '@focusguard/contracts';
import { CATEGORY_LABELS } from '@focusguard/contracts';
import { apiRequest, ApiError } from '@/lib/api';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';

/**
 * Guided session creation.
 *
 * Steps: goal -> duration & mode -> restrictions -> preview -> commit.
 * The session is only committed after the user reviews the server-generated
 * preview and explicitly confirms. The signed policy and server-controlled end
 * time are issued by the backend at commit time; this page never invents them.
 *
 * The session is bound to a registered browser extension, because the backend
 * never enforces navigation in real time. The extension picks up the committed
 * policy from the API.
 */

const DURATIONS = [15, 25, 30, 45, 50, 60, 90, 120];

type Step = 1 | 2 | 3 | 4;

export default function NewSessionPage() {
  const authed = useRequireAuth();
  const router = useRouter();

  const [goals, setGoals] = useState<Goal[]>([]);
  const [restrictions, setRestrictions] = useState<Restriction[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [step, setStep] = useState<Step>(1);
  const [goalId, setGoalId] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(50);
  const [strictness, setStrictness] = useState<'normal' | 'strict'>('strict');
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<PrepareSessionResponse | null>(null);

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
      setDevices(d.devices);
      if (g.goals.length === 1) setGoalId(g.goals[0]!.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authed) void load();
  }, [authed, load]);

  const extension = useMemo(
    () => devices.find((d) => d.type === 'chrome_extension' || d.type === 'edge_extension') ?? null,
    [devices],
  );
  const goal = goals.find((g) => g.id === goalId) ?? null;

  if (!authed) return <AuthLoading />;

  async function prepare(): Promise<void> {
    if (!extension) {
      setError('Register the FocusGuard extension before starting a session.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const body: PrepareSessionRequest = {
        goalId,
        durationMinutes,
        strictness,
        restrictionIds: selected,
        deviceId: extension.id,
      };
      const response = await apiRequest<PrepareSessionResponse>('/sessions/prepare', {
        method: 'POST',
        body,
        idempotencyKey: crypto.randomUUID(),
      });
      setPreview(response);
      setStep(4);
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
      await apiRequest<StartSessionResponse>(`/sessions/${preview.session.id}/start`, {
        method: 'POST',
        idempotencyKey: crypto.randomUUID(),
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

  if (loading) {
    return (
      <div className="empty">
        <span className="spinner" aria-label="Loading" />
      </div>
    );
  }

  if (!extension) {
    return (
      <div className="stack">
        <h1>Start a focus session</h1>
        <div className="card empty">
          <p>No browser extension is registered yet.</p>
          <p className="hint">
            FocusGuard enforces sessions locally in Chrome or Edge. Install the extension and sign in once, then return
            here.
          </p>
          <Link href="/settings" className="button sm mt">
            View devices in settings
          </Link>
        </div>
      </div>
    );
  }

  if (goals.length === 0) {
    return (
      <div className="stack">
        <h1>Start a focus session</h1>
        <div className="card empty">
          <p>Create a goal first.</p>
          <p className="hint">The classifier judges every page against your active goal.</p>
          <Link href="/goals" className="button primary sm mt">
            Create a goal
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="row between">
        <div>
          <h1>Start a focus session</h1>
          <p className="muted">Commit to focused work. FocusGuard protects it until the end time.</p>
        </div>
        <span className="pill">{`Step ${step} of 4`}</span>
      </div>

      {error && <p className="error-text">{error}</p>}

      <div className="card">
        {step === 1 && (
          <div className="stack">
            <h2>What are you working on?</h2>
            <p className="hint">Every page opened during the session is judged against this goal.</p>
            <div className="stack" role="radiogroup" aria-label="Select a goal">
              {goals.map((item) => (
                <label key={item.id} className={`card ${goalId === item.id ? 'selected-card' : ''}`} style={{ cursor: 'pointer' }}>
                  <div className="row">
                    <input
                      type="radio"
                      name="goal"
                      value={item.id}
                      checked={goalId === item.id}
                      onChange={() => setGoalId(item.id)}
                    />
                    <div>
                      <strong>{item.title}</strong>
                      <p className="muted small" style={{ margin: '4px 0 0' }}>
                        {item.description}
                      </p>
                    </div>
                  </div>
                </label>
              ))}
            </div>
            <div className="row">
              <button className="button primary" type="button" disabled={!goalId} onClick={() => setStep(2)}>
                Continue
              </button>
              <Link href="/goals" className="button ghost sm">
                Manage goals
              </Link>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="stack">
            <h2>How long and how strict?</h2>
            <div className="field">
              <label htmlFor="duration">Duration</label>
              <select id="duration" value={durationMinutes} onChange={(e) => setDurationMinutes(Number(e.target.value))}>
                {DURATIONS.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes} minutes
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="strictness">Mode</label>
              <select
                id="strictness"
                value={strictness}
                onChange={(e) => setStrictness(e.target.value as 'normal' | 'strict')}
              >
                <option value="normal">Normal — reminders, manual blocks still apply</option>
                <option value="strict">Strict — cannot pause, shorten, or edit</option>
              </select>
            </div>
            {strictness === 'strict' ? (
              <div className="card">
                <strong>Strict mode commitment</strong>
                <ul className="muted small">
                  <li>No pause, shorten, goal-edit, or restriction-removal control.</li>
                  <li>The server controls the end time; closing the browser does not end the session.</li>
                  <li>The only early exit is a signed emergency release with a stated reason and a cooldown.</li>
                </ul>
              </div>
            ) : (
              <p className="hint">Normal mode still blocks your manual restrictions until the committed end time.</p>
            )}
            <div className="row">
              <button className="button ghost" type="button" onClick={() => setStep(1)}>
                Back
              </button>
              <button className="button primary" type="button" onClick={() => setStep(3)}>
                Continue
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="stack">
            <h2>What should be blocked?</h2>
            <p className="hint">
              Manual restrictions always take priority. AI can never reopen a site you block here.
            </p>
            {restrictions.length === 0 ? (
              <div className="empty">
                <p>No saved restrictions.</p>
                <p className="hint">You can still start; the classifier will judge pages against your goal.</p>
                <Link href="/restrictions" className="button sm mt">
                  Add restrictions
                </Link>
              </div>
            ) : (
              <div className="chips">
                {restrictions.map((restriction) => {
                  const active = selected.includes(restriction.id);
                  const label =
                    restriction.kind === 'category'
                      ? CATEGORY_LABELS[restriction.value as keyof typeof CATEGORY_LABELS] ?? restriction.value
                      : restriction.value;
                  return (
                    <button
                      key={restriction.id}
                      type="button"
                      className={`chip ${active ? 'selected' : ''}`}
                      aria-pressed={active}
                      onClick={() => toggleRestriction(restriction.id)}
                    >
                      {label}
                      {active ? ' ✓' : ''}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="row">
              <button className="button ghost" type="button" onClick={() => setStep(2)}>
                Back
              </button>
              <button className="button primary" type="button" onClick={() => void prepare()} disabled={busy}>
                {busy ? 'Preparing…' : 'Review commitment'}
              </button>
            </div>
          </div>
        )}

        {step === 4 && preview && (
          <div className="stack">
            <h2>Review your commitment</h2>
            <div className="grid grid-2">
              <div>
                <p className="label faint small">Goal</p>
                <strong>{preview.preview.goalTitle}</strong>
                <p className="muted small">{preview.preview.goalDescription}</p>
              </div>
              <div>
                <p className="label faint small">Session</p>
                <p className="small">
                  {preview.preview.durationMinutes} minutes · <span className="pill strict">{preview.preview.strictness}</span>
                </p>
                <p className="hint">
                  Starts {new Date(preview.preview.startAt).toLocaleTimeString()} · ends{' '}
                  {new Date(preview.preview.expectedEndAt).toLocaleTimeString()}
                </p>
              </div>
            </div>

            <div>
              <p className="label faint small">Restrictions</p>
              {preview.preview.restrictions.length === 0 ? (
                <p className="muted small">None. Goal-aware classification will still apply.</p>
              ) : (
                <div className="chips">
                  {preview.preview.restrictions.map((r) => (
                    <span key={`${r.kind}:${r.value}`} className="pill">
                      {r.label}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="card">
              <strong>Before you commit</strong>
              <ul className="muted small">
                {preview.preview.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>

            {error && <p className="error-text">{error}</p>}

            <div className="row">
              <button className="button ghost" type="button" onClick={() => setStep(3)} disabled={busy}>
                Back
              </button>
              <button className="button primary" type="button" onClick={() => void commit()} disabled={busy}>
                {busy ? 'Committing…' : 'Commit and start'}
              </button>
            </div>
          </div>
        )}
      </div>

      <p className="hint">
        Session enforced by <strong>{extension.name}</strong> · last seen{' '}
        {extension.lastSeenAt ? new Date(extension.lastSeenAt).toLocaleString() : 'never'}
      </p>
    </div>
  );
}
