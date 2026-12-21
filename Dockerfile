# KTech ERP image for running on a NAS or any Docker host (see deploy/nas/README.md).
# The build stage always runs on the build machine's own CPU (fast), because .next output is plain JavaScript.
# Only the last stage installs per-CPU packages, so an arm64 image (QNAP TS-332X) builds quickly on x86.

FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build \
 && npx esbuild src/db/docker-init.ts --bundle --platform=node --target=node22 --format=cjs \
      --packages=external --define:require.main=undefined --outfile=dist/db-init.cjs

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    NODE_OPTIONS=--max-old-space-size=512
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/dist ./dist
COPY package.json next.config.ts server.mjs ./
COPY server ./server
COPY drizzle ./drizzle
COPY docs/ktec-usage-guide.html ./docs/ktec-usage-guide.html
COPY src/pdf/fonts ./src/pdf/fonts
COPY src/server/fonts ./src/server/fonts
COPY src/pdf/logo.png ./src/pdf/logo.png
RUN rm -rf .next/cache && chown -R node:node /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "-c", "node dist/db-init.cjs && exec node server.mjs"]
