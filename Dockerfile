# Strata Cloud backend — Cloud Run image.
# Multi-stage build: compile TypeScript + generate the Prisma client (WASM query compiler,
# no native engine binary), then ship only production dependencies + dist/ at runtime.

FROM node:22-slim AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig*.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN npm run build

FROM node:22-trixie-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends gdal-bin && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY assets ./assets

# Cloud Run injects PORT (default 8080); core/config.ts reads it via env.PORT.
CMD ["node", "dist/server.js"]
