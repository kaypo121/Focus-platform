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
# Copy only the runtime pieces and run as the unprivileged `node` user.
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=build --chown=node:node /app/apps/backend/package.json ./apps/backend/
COPY --from=build --chown=node:node /app/apps/backend/node_modules ./apps/backend/node_modules
COPY --from=build --chown=node:node /app/apps/backend/dist ./apps/backend/dist
COPY --from=build --chown=node:node /app/apps/backend/drizzle ./apps/backend/drizzle
COPY --from=build --chown=node:node /app/packages/contracts/package.json ./packages/contracts/
COPY --from=build --chown=node:node /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY --from=build --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build --chown=node:node /app/packages/policy-schema/package.json ./packages/policy-schema/
COPY --from=build --chown=node:node /app/packages/policy-schema/node_modules ./packages/policy-schema/node_modules
COPY --from=build --chown=node:node /app/packages/policy-schema/dist ./packages/policy-schema/dist
COPY --from=build --chown=node:node /app/packages/policy-engine/package.json ./packages/policy-engine/
COPY --from=build --chown=node:node /app/packages/policy-engine/node_modules ./packages/policy-engine/node_modules
COPY --from=build --chown=node:node /app/packages/policy-engine/dist ./packages/policy-engine/dist
USER node
EXPOSE 4000
CMD ["node", "apps/backend/dist/main.js"]
