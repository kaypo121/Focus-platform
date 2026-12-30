/** @type {import('next').NextConfig} */
const isProduction = process.env.NODE_ENV === 'production';
// Vercel routes /api/* to the backend service on the same origin, so the
// production default is a relative URL. Local development and split-origin
// Docker deployments can still set NEXT_PUBLIC_BACKEND_URL explicitly.
// BACKEND_URL is a runtime-only Vercel service binding and is intentionally not
// read at build time.
const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL ?? (isProduction ? '' : 'http://localhost:4000');

let apiOrigin = '';
try {
  apiOrigin = new URL(backendUrl).origin;
} catch {
  apiOrigin = '';
}

const contentSecurityPolicy = [
  `default-src 'self'`,
  `script-src 'self' 'unsafe-inline'${isProduction ? '' : " 'unsafe-eval'"}`,
  `style-src 'self' 'unsafe-inline'`,
  `img-src 'self' data: blob:`,
  `font-src 'self' data:`,
  `connect-src 'self'${apiOrigin ? ` ${apiOrigin}` : ''}${isProduction ? '' : ' ws: wss:'}`,
  `object-src 'none'`,
  `base-uri 'self'`,
  `form-action 'self'`,
  `frame-ancestors 'none'`,
].join('; ');

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  env: {
    NEXT_PUBLIC_BACKEND_URL: backendUrl,
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: contentSecurityPolicy },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
