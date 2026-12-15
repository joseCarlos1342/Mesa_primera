# Debian slim — compatible con binarios bundled de Playwright (glibc)
FROM node:24-slim

WORKDIR /app

# Instalar dependencias del sistema para FFmpeg y Playwright
RUN apt-get update && apt-get install -y --no-install-recommends \
  ffmpeg \
  && rm -rf /var/lib/apt/lists/*

# Instalar Playwright con Chromium y ffmpeg bundled (incluye deps del sistema)
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# Install dependencies for overall workspace
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/game-server/package.json ./apps/game-server/

# Install dependencies
RUN corepack enable && pnpm install --frozen-lockfile --filter game-server...

# Instalar Chromium + ffmpeg de Playwright con sus dependencias de sistema
RUN pnpm --filter game-server exec playwright install --with-deps chromium && pnpm --filter game-server exec playwright install ffmpeg

# Solo las fuentes del motor. El contexto excluye entornos y artefactos locales.
COPY apps/game-server/tsconfig.json ./apps/game-server/
COPY apps/game-server/src ./apps/game-server/src
WORKDIR /app/apps/game-server
# Build step
RUN pnpm exec tsc

# Crear almacenamiento persistente y ejecutar el runtime sin root.
ENV NODE_ENV=production
ENV REPLAY_STORAGE_DIR=/data/replays
RUN mkdir -p /data/replays && chown -R node:node /data/replays

EXPOSE 2567 2568

# Volumen para persistir grabaciones entre reinicios del contenedor
VOLUME ["/data/replays"]

USER node

# Start the built server
CMD ["node", "dist/index.js"]
