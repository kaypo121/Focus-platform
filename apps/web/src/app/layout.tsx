import type { Metadata } from 'next';
import { Bricolage_Grotesque, Figtree } from 'next/font/google';
import './globals.css';
import { AuthProvider } from '@/lib/auth';
import { SiteHeader } from '@/components/site-header';

const display = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-display', display: 'swap' });
const body = Figtree({ subsets: ['latin'], variable: '--font-body', display: 'swap' });

export const metadata: Metadata = {
  title: 'FocusGuard',
  description: 'Goal-aware focus sessions. Protect your concentration by blocking what is not relevant to your goal.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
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