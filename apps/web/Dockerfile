FROM node:26-slim AS base
RUN npm install -g pnpm@12.31.0
WORKDIR /app

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/package.json
COPY packages/tsconfig/package.json packages/tsconfig/package.json
COPY packages/eslint-config/package.json packages/eslint-config/package.json
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/config/package.json packages/config/package.json
RUN pnpm install --frozen-lockfile --filter @bunker46/web...

FROM base AS build
# The dependencies come from the deps stage, so pnpm must not install them again before each command.
ENV pnpm_config_verify_deps_before_run=false
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=deps /app/packages ./packages
COPY . .
WORKDIR /app
# The commit to show under Settings. Without it, the build looks in the .git directory.
ARG GIT_COMMIT
RUN pnpm --filter @bunker46/web... run build

FROM caddy:2-alpine AS production
COPY --from=build /app/apps/web/dist /srv
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
EXPOSE 8080
