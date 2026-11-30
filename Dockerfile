# One image definition for every service. Build with --build-arg SERVICE=<name>
# (gateway | auth-service | inference-engine | metering-consumer | admin-api | migrate).

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/common/package.json packages/common/
COPY services/gateway/package.json services/gateway/
COPY services/auth-service/package.json services/auth-service/
COPY services/inference-engine/package.json services/inference-engine/
COPY services/metering-consumer/package.json services/metering-consumer/
COPY services/admin-api/package.json services/admin-api/
RUN npm ci --no-audit --no-fund

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY services ./services
COPY db ./db
COPY docs ./docs
ARG SERVICE
ENV SERVICE=${SERVICE}
USER node
# TypeScript runs directly through tsx (lab-grade; no separate compile step).
CMD ["sh", "-c", "if [ \"$SERVICE\" = migrate ]; then exec node --import tsx db/migrate.ts; else exec node --import tsx services/$SERVICE/src/index.ts; fi"]
