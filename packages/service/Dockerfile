# ─────────────────────────────────────────────────────────────
# Stage 1 – Builder
# Install all deps (including devDependencies) and compile TypeScript.
# ─────────────────────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app

# Copy manifests first so Docker layer-cache skips the install
# step when only source files change.
COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src

RUN npm run build:prod

# ─────────────────────────────────────────────────────────────
# Stage 2 – Runtime
# Lean image: production deps only, no compiler toolchain,
# no shell-writable source tree.
# ─────────────────────────────────────────────────────────────
FROM node:20-alpine AS runtime

# dumb-init reaps zombie processes and forwards OS signals cleanly
# so the Node process shuts down gracefully on SIGTERM.
RUN apk add --no-cache dumb-init

# Create a non-root user/group.  UID/GID 1001 avoids clash with
# the default 1000 that many base images use.
RUN addgroup -S appgroup && adduser -S appuser -G appgroup -u 1001

WORKDIR /app

# Install production dependencies before switching to the
# non-root user so npm can write to node_modules.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Pull the compiled output from the builder stage.
COPY --from=builder /app/dist ./dist

# Hand ownership of the working directory to the non-root user.
RUN chown -R appuser:appgroup /app

USER appuser

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "\
    require('http').get('http://localhost:3001/health', (r) => {\
      process.exit(r.statusCode === 200 ? 0 : 1);\
    }).on('error', () => process.exit(1));"

ENTRYPOINT ["/usr/bin/dumb-init", "--"]
CMD ["node", "dist/index.js"]
