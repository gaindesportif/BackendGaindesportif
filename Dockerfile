FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit
COPY . .
RUN npm run build

FROM node:22-alpine AS runtime-dependencies
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --no-audit && npm cache clean --force

# The release job runs this target once with the database owner's credential.
FROM runtime-dependencies AS migration
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node prisma.config.ts ./prisma.config.ts
COPY --chown=node:node scripts/deploy-migrations.mjs ./scripts/deploy-migrations.mjs
USER node
ENTRYPOINT ["node", "scripts/deploy-migrations.mjs"]
CMD ["status"]

FROM runtime-dependencies AS production
ENV NODE_ENV=production PORT=4000 MEDIA_PUBLIC_ENABLED=true
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/prisma ./prisma
COPY --from=builder --chown=node:node /app/prisma.config.ts ./prisma.config.ts
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
