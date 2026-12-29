# moodforge library server + built browser app in one container (amd64 and arm64; apps-1 is arm64).
# Data (SQLite index, signing key) lives in /data (mount a volume); audio lives in S3 (STORAGE=s3).
# Settings come from the environment, see .env.example. Deployed with the apps-server setup (./deploy.sh moodforge).
# The same image on every build: the version for the reader, the digest is what counts. Dependabot raises both
# (.github/dependabot.yml); the major version is the one in .nvmrc.
FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/domain/package.json packages/domain/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
RUN npm ci
COPY packages/domain packages/domain
COPY apps/web apps/web
RUN npm run build

FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
# ffmpeg measures duration and loudness of generated files on the server
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data \
    WEB_DIST=/app/apps/web/dist
COPY package.json package-lock.json ./
COPY packages/domain/package.json packages/domain/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
RUN npm ci --omit=dev --workspace @moodforge/server --include-workspace-root=false && npm cache clean --force \
    && mkdir -p /data && chown node:node /data
COPY packages/domain/src packages/domain/src
COPY apps/server/src apps/server/src
# Not dry-run.ts: it needs the fakes of the tests, which are not in the image.
COPY apps/server/scripts/backup.ts apps/server/scripts/restore.ts apps/server/scripts/migrate-to-s3.ts apps/server/scripts/s3-check.ts apps/server/scripts/live-check.ts apps/server/scripts/
COPY --from=build /app/apps/web/dist apps/web/dist
USER node
WORKDIR /app/apps/server
EXPOSE 8787
HEALTHCHECK --interval=1m --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "--import", "tsx", "src/main.ts"]
