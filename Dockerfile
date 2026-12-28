FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@12.23.0 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY apps/web ./apps/web
# Single-service mode: empty VITE_API_URL makes web call same origin (relative paths)
ARG VITE_API_URL=""
ENV VITE_API_URL=$VITE_API_URL
RUN rm -rf packages/shared/dist apps/api/dist apps/web/dist \
  && pnpm --filter @clinicq/shared build \
  && pnpm --filter @clinicq/api exec prisma generate \
  && pnpm --filter @clinicq/api build \
  && pnpm --filter @clinicq/web build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/prisma ./apps/api/prisma
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY package.json pnpm-workspace.yaml ./

RUN chown -R node:node /app
USER node

EXPOSE 4000

# Single-service demo mode serves both Web PWA and API + Socket.io (+ optional in-process worker)
# Separate worker command (optional): node apps/api/dist/worker.js
# Schema/index release step: pnpm --filter @clinicq/api exec prisma db push && pnpm --filter @clinicq/api db:indexes
CMD ["node", "apps/api/dist/server.js"]
