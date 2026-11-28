# syntax=docker/dockerfile:1
# FocusGuard API image. Build from the repository root:
#   docker build -f apps/backend/Dockerfile -t focusguard-api .

FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /app

# Install only what the backend and its workspace packages need.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/extension/package.json apps/extension/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/policy-schema/package.json packages/policy-schema/package.json
COPY packages/policy-engine/package.json packages/policy-engine/package.json
COPY packages/test-fixtures/package.json packages/test-fixtures/package.json
COPY ai/eval/package.json ai/eval/package.json
RUN pnpm install --frozen-lockfile

COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/backend ./apps/backend
RUN pnpm build:packages && pnpm --filter @focusguard/backend build

FROM node:22-alpine AS runtime
RUN corepack enable
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
EXPOSE 4000
CMD ["node", "apps/backend/dist/main.js"]
