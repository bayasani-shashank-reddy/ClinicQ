FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@12.23.0 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN pnpm install --frozen-lockfile --filter @clinicq/shared --filter @clinicq/api

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
RUN rm -rf packages/shared/dist apps/api/dist \
  && pnpm --filter @clinicq/shared build \
  && pnpm --filter @clinicq/api exec prisma generate \
  && pnpm --filter @clinicq/api build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Copy node_modules from build (after prisma generate) so generated .prisma/client is preserved
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/prisma ./apps/api/prisma
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY package.json pnpm-workspace.yaml ./

RUN chown -R node:node /app
USER node

EXPOSE 4000

# Two start commands using this same image:
#   API:    node apps/api/dist/server.js
#   Worker: node apps/api/dist/worker.js
# Release step:
#   npx --prefix apps/api prisma migrate deploy
CMD ["node", "apps/api/dist/server.js"]
