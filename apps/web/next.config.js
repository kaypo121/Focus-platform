/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The API base URL is read at request time from the server (see src/lib/server-config.ts)
  // and exposed to the client via NEXT_PUBLIC_BACKEND_URL at build time.
  env: {
    NEXT_PUBLIC_BACKEND_URL: process.env.BACKEND_URL ?? 'http://localhost:4000',
  },
};

module.exports = nextConfig;