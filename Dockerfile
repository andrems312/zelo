# syntax=docker/dockerfile:1
# Imagem única: a API serve o frontend compilado (mesma origem).

FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/e2e/package.json apps/e2e/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build \
  && pnpm --filter @zelo/api deploy --prod --legacy /out \
  && cp -r apps/api/dist apps/api/drizzle /out/ \
  && cp -r apps/web/dist /out/web

FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    PORT=3333 \
    WEB_DIST_DIR=/app/web \
    STORAGE_DIR=/data/uploads
WORKDIR /app
COPY --from=build --chown=node:node /out /app
# Anexos (fotos e documentos) ficam fora da imagem, num volume persistente.
RUN mkdir -p /data/uploads && chown -R node:node /data
VOLUME /data
USER node
EXPOSE 3333
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://localhost:3333/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Aplica migrações pendentes e sobe o servidor.
CMD ["sh", "-c", "node dist/db/migrate.js && node dist/server.js"]
