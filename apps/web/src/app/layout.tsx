import type { Metadata } from 'next';
import './globals.css';
import { AuthProvider } from '@/lib/auth';
import { SiteHeader } from '@/components/site-header';

export const metadata: Metadata = {
  title: 'FocusGuard',
  description: 'Goal-aware focus sessions. Protect your concentration by blocking what is not relevant to your goal.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>
          <div className="app-shell">
            <SiteHeader />
            <main className="main">
              <div className="container">{children}</div>
            </main>
          </div>
        </AuthProvider>
      </body>
    </html>
  );
}