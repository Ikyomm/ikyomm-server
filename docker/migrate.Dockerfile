# syntax=docker/dockerfile:1.7
#
# ikyomm-migrate: a tiny image that contains ONLY the migration runner and the migration files.
# The deploy pipeline runs it on the server, on the internal network, after a verified backup:
#   docker run --rm --network dokploy-network --env-file /etc/ikyomm/env/server.env \
#     -e IKYOMM_ALLOW_REMOTE_MIGRATE=1 ghcr.io/ikyomm/ikyomm-migrate:<sha> status|apply
# Versions are pinned to the ones in pnpm-lock.yaml.

FROM node:22-alpine AS build
WORKDIR /b
RUN npm init -y >/dev/null \
 && npm pkg set type=module >/dev/null \
 && npm install --no-audit --no-fund esbuild@0.25.12 pg@8.22.0 drizzle-orm@0.45.2 >/dev/null
COPY packages/database/src/migration.ts ./src/migration.ts
RUN npx esbuild src/migration.ts --bundle --platform=node --format=esm --target=node22 \
      --external:pg-native --outfile=dist/migrate.mjs --log-level=warning \
      --banner:js="import { createRequire } from 'module'; const require = createRequire(import.meta.url);"

FROM node:22-alpine
WORKDIR /app
COPY --from=build /b/dist/migrate.mjs ./dist/migrate.mjs
COPY packages/database/drizzle ./drizzle
USER node
ENTRYPOINT ["node", "dist/migrate.mjs"]
CMD ["status"]
