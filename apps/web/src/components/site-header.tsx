'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { Logo } from '@/components/visuals';

const NAV = [
  { href: '/', label: 'Dashboard' },
  { href: '/study', label: 'Study' },
  { href: '/sessions/new', label: 'Start session' },
  { href: '/goals', label: 'Goals' },
  { href: '/restrictions', label: 'Restrictions' },
  { href: '/history', label: 'History' },
  { href: '/settings', label: 'Settings' },
];

export function SiteHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, loading, logout } = useAuth();

  // Auth screens render without the app chrome.
  if (pathname === '/login' || pathname === '/register') return null;

  return (
    <header className="topnav">
      <div className="container topnav-inner">
        <Link href="/" className="brand">
          <Logo size={26} />
          FocusGuard
        </Link>
        {!loading && user && (
          <nav>
            {NAV.map((item) => (
              <Link key={item.href} href={item.href} className={pathname === item.href ? 'active' : ''}>
                {item.label}
              </Link>
            ))}
          </nav>
        )}
        <div className="account">
          {loading ? (
            <span className="spinner" aria-label="Loading" />
          ) : user ? (
            <>
              <span className="avatar" title={user.email} aria-label={user.email}>{user.email.slice(0, 1).toUpperCase()}</span>
              <button
                className="button ghost sm"
                type="button"
                onClick={async () => {
                  await logout();
                  router.push('/login');
                }}
              >
                Sign out
              </button>
            </>
          ) : (
            <Link href="/login" className="button sm">
              Sign in
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}