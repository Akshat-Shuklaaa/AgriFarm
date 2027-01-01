FROM node:24-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN --mount=type=secret,id=npm_ca if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; npm ci --no-audit --no-fund

COPY tsconfig.json ./
COPY src/ ./src/

RUN npm run build && npm prune --omit=dev --offline --no-audit

FROM node:24-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

COPY schema.sql migrate.mjs transfer.mjs ./
USER node
EXPOSE 4000

CMD ["node", "dist/server.js"]
