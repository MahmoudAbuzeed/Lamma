# Debian base: Prisma engines need OpenSSL 3 (Alpine's musl build is flaky).
FROM node:20-bookworm-slim AS base

FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
RUN npm run build

FROM base AS runner
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl libssl3 ca-certificates curl ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/contracts ./contracts
COPY --from=builder /app/content ./content
COPY --from=builder /app/tsconfig.json ./
COPY --from=builder /app/tsconfig.seed.json ./
RUN npx prisma generate
RUN test -f ./dist/src/main.js || (echo "Missing dist/src/main.js" && ls -laR ./dist && exit 1)
COPY docker-entrypoint.sh ./
RUN chmod +x docker-entrypoint.sh
RUN groupadd -r appuser && useradd -r -g appuser -d /app appuser && chown -R appuser:appuser /app
USER appuser
EXPOSE 3000
CMD ["./docker-entrypoint.sh"]
