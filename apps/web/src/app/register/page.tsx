'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Logo, RingsArt } from '@/components/visuals';
import { useAuth } from '@/lib/auth';
import { ApiError } from '@/lib/api';

export default function RegisterPage() {
  const { register } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await register(email, password, displayName || undefined);
      router.push('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create your account.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <aside className="auth-art" aria-hidden="true">
        <RingsArt />
        <div className="auth-art-copy">
          <Logo size={34} />
          <h2>Say what you are working on. We guard the rest.</h2>
          <p>FocusGuard blocks pages that do not serve your goal, and lets the ones that do through.</p>
        </div>
      </aside>
      <div className="card auth-card">
        <h1>Create your account</h1>
        <p className="sub">Start protecting your focus in under two minutes.</p>
        <form onSubmit={submit} className="stack">
          <div className="field">
            <label htmlFor="name">Name (optional)</label>
            <input id="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={80} />
          </div>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <div className="row">
              <input
                id="password"
                type={show ? 'text' : 'password'}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={10}
              />
              <button type="button" className="button ghost sm" onClick={() => setShow((s) => !s)}>
                {show ? 'Hide' : 'Show'}
              </button>
            </div>
            <p className="hint">At least 10 characters, avoiding common passwords.</p>
          </div>
          {error && <p className="error-text">{error}</p>}
          <button className="button primary block" type="submit" disabled={busy}>
            {busy ? 'Creating…' : 'Create account'}
          </button>
        </form>
        <p className="hint mt">
          Already have an account? <Link href="/login">Sign in</Link>
        </p>
      </div>
    </div>
  );
}