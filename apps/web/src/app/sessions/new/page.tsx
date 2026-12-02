'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type {
  ActivityType,
  Device,
  PrepareSessionRequest,
  PrepareSessionResponse,
  Restriction,
  StartSessionResponse,
} from '@focusguard/contracts';
import { CATEGORY_LABELS, MAX_DURATION_MINUTES, MIN_DURATION_MINUTES } from '@focusguard/contracts';
import { apiRequest, ApiError } from '@/lib/api';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';

const DURATIONS = [15, 25, 30, 45, 50, 60, 90, 120];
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

type Step = 1 | 2 | 3 | 4;

export default function NewSessionPage() {
  const authed = useRequireAuth();
  const router = useRouter();

  const [restrictions, setRestrictions] = useState<Restriction[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [step, setStep] = useState<Step>(1);
  const [activityType, setActivityType] = useState<ActivityType>('study');
  const [activityTitle, setActivityTitle] = useState('');
  const [activityDescription, setActivityDescription] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(50);
  const [customDuration, setCustomDuration] = useState('50');
  const [strictness, setStrictness] = useState<'normal' | 'strict'>('strict');
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<PrepareSessionResponse | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [r, d] = await Promise.all([
        apiRequest<{ restrictions: Restriction[] }>('/restrictions'),
        apiRequest<{ devices: Device[] }>('/devices'),
      ]);
      setRestrictions(r.restrictions);
      setDevices(d.devices);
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

  if (!authed) return <AuthLoading />;

  function setDuration(value: number) {
    setDurationMinutes(value);
    setCustomDuration(String(value));
  }

  function onCustomDuration(value: string) {
    setCustomDuration(value);
    const parsed = Number(value);
    if (Number.isInteger(parsed)) setDurationMinutes(parsed);
  }

  const canContinueActivity = activityTitle.trim().length >= 2;
  const durationValid = Number.isInteger(durationMinutes) && durationMinutes >= MIN_DURATION_MINUTES && durationMinutes <= MAX_DURATION_MINUTES;

  async function prepare(): Promise<void> {
    if (!extension) {
      setError('Register the FocusGuard extension before starting a session.');
      return;
    }
    if (!canContinueActivity || !durationValid) {
      setError(`Enter an activity and a duration between ${MIN_DURATION_MINUTES} and ${MAX_DURATION_MINUTES} minutes.`);
      return;
    }
    setError('');
    setBusy(true);
    try {
      const body: PrepareSessionRequest = {
        activity: {
          type: activityType,
          title: activityTitle.trim(),
          description: activityDescription.trim(),
        },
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

  return (
    <div className="stack">
      <div className="row between">
        <div>
          <h1>Start a focus session</h1>
          <p className="muted">Choose an activity, commit to a duration, and protect your focus until the end.</p>
        </div>
        <span className="pill">{`Step ${step} of 4`}</span>
      </div>

      {error && <p className="error-text">{error}</p>}

      <div className="card">
        {step === 1 && (
          <div className="stack">
            <h2>What are you doing?</h2>
            <p className="hint">FocusGuard uses this activity to judge whether pages are relevant during the session.</p>
            <div className="chips" role="radiogroup" aria-label="Activity type">
              {ACTIVITIES.map((item) => (
                <button
                  key={item.type}
                  type="button"
                  className={`chip ${activityType === item.type ? 'selected' : ''}`}
                  aria-pressed={activityType === item.type}
                  onClick={() => setActivityType(item.type)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <p className="hint small">{ACTIVITIES.find((a) => a.type === activityType)?.hint}</p>
            <div className="field">
              <label htmlFor="activityTitle">Activity title</label>
              <input
                id="activityTitle"
                value={activityTitle}
                onChange={(e) => setActivityTitle(e.target.value)}
                placeholder="e.g. Study for biology exam"
                maxLength={120}
              />
            </div>
            <div className="field">
              <label htmlFor="activityDescription">Task description (optional)</label>
              <textarea
                id="activityDescription"
                value={activityDescription}
                onChange={(e) => setActivityDescription(e.target.value)}
                placeholder="What should count as relevant? Add details to improve relevance decisions."
                maxLength={2000}
                rows={4}
              />
            </div>
            <div className="row">
              <button className="button primary" type="button" disabled={!canContinueActivity} onClick={() => setStep(2)}>
                Continue
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="stack">
            <h2>How long and how strict?</h2>
            <div className="field">
              <label>Duration</label>
              <div className="chips">
                {DURATIONS.map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    className={`chip ${durationMinutes === minutes ? 'selected' : ''}`}
                    aria-pressed={durationMinutes === minutes}
                    onClick={() => setDuration(minutes)}
                  >
                    {minutes} min
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <label htmlFor="customDuration">Custom duration (minutes)</label>
              <input
                id="customDuration"
                type="number"
                min={MIN_DURATION_MINUTES}
                max={MAX_DURATION_MINUTES}
                value={customDuration}
                onChange={(e) => onCustomDuration(e.target.value)}
              />
              <p className="hint small">{MIN_DURATION_MINUTES}-{MAX_DURATION_MINUTES} minutes.</p>
            </div>
            <div className="field">
              <label htmlFor="strictness">Mode</label>
              <select
                id="strictness"
                value={strictness}
                onChange={(e) => setStrictness(e.target.value as 'normal' | 'strict')}
              >
                <option value="normal">Normal - manual blocks still apply</option>
                <option value="strict">Strict - cannot pause, shorten, or edit</option>
              </select>
            </div>
            {strictness === 'strict' ? (
              <div className="card">
                <strong>Strict mode commitment</strong>
                <ul className="muted small">
                  <li>No pause, shorten, or session edits after commit.</li>
                  <li>The server controls the end time; closing the browser does not end the session.</li>
                  <li>The only early exit is a signed emergency release with a stated reason and cooldown.</li>
                </ul>
              </div>
            ) : (
              <p className="hint">Normal mode still blocks your manual restrictions until the committed end time.</p>
            )}
            <div className="row">
              <button className="button ghost" type="button" onClick={() => setStep(1)}>
                Back
              </button>
              <button className="button primary" type="button" disabled={!durationValid} onClick={() => setStep(3)}>
                Continue
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="stack">
            <h2>What should be blocked?</h2>
            <p className="hint">Manual restrictions always take priority. AI cannot reopen a site you block here.</p>
            {restrictions.length === 0 ? (
              <div className="empty">
                <p>No saved restrictions.</p>
                <p className="hint">You can still start; activity-aware classification will still apply.</p>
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
              <button className="button primary" type="button" onClick={() => void prepare()} disabled={busy || !durationValid}>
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
                <p className="label faint small">Activity</p>
                <strong>{preview.preview.activityTitle ?? preview.preview.goalTitle}</strong>
                <p className="muted small">{preview.preview.activityDescription ?? preview.preview.goalDescription}</p>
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
                <p className="muted small">None. Activity-aware classification will still apply.</p>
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
                {busy ? 'Committing...' : 'Commit and start'}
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
