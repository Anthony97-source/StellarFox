# Running the stack locally

This guide covers running the backend service together with PostgreSQL and Redis
using the dedicated `docker-compose.service.yml` file. If you want the full stack
(frontend, indexer, etc.) see [GETTING_STARTED.md](./GETTING_STARTED.md).

## Prerequisites

| Tool | Minimum version | Install |
|------|-----------------|---------|
| Docker | 24+ | https://docs.docker.com/get-docker/ |
| Docker Compose | v2 (bundled with Docker Desktop) | — |
| `bash` | 3.2+ | pre-installed on macOS / Linux |

> **Windows users**: run all commands inside WSL 2.

---

## 1. Clone the repository

```bash
git clone https://github.com/Joyyyb/StellarFox.git
cd StellarFox
```

---

## 2. Run the preflight check

Before starting any containers, run the preflight script. It verifies that Docker
is available, the required ports are free, and that the compose file is valid.

```bash
bash scripts/preflight.sh
```

A passing run looks like:

```
[preflight] ✔  Docker is running
[preflight] ✔  docker compose is available
[preflight] ✔  Port 5432 is free
[preflight] ✔  Port 6379 is free
[preflight] ✔  Port 3001 is free
[preflight] ✔  docker-compose.service.yml is present
[preflight] ✔  packages/service/Dockerfile is present
[preflight] All checks passed.
```

If any check fails the script exits with a non-zero status and prints what needs
fixing.

---

## 3. Start the stack

```bash
docker compose -f docker-compose.service.yml up --build
```

Docker Compose will:

1. Pull `postgres:15-alpine` and `redis:7-alpine`.
2. Build `packages/service` using the multi-stage Dockerfile (builder → runtime).
3. Start PostgreSQL, then Redis (both pass health checks before the service
   starts), then the service.

Detached mode (run in background):

```bash
docker compose -f docker-compose.service.yml up --build -d
```

---

## 4. Verify the stack is healthy

```bash
# Show container status and health
docker compose -f docker-compose.service.yml ps

# Hit the backend health endpoint
curl -s http://localhost:3001/health | jq .
```

Expected response from the health endpoint:

```json
{
  "status": "ok",
  "db": "connected",
  "redis": "connected"
}
```

---

## 5. Environment variables

The compose file ships with safe defaults for local development. For anything
beyond localhost you should supply overrides. The recommended approach is a
`.env` file at the project root; Docker Compose picks it up automatically.

Create a `.env` from the example in the backend package:

```bash
cp packages/service/.env.example .env   # or backend/.env.example if the symlink
                                         # is not yet in place
```

Key variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | `postgresql://bankerchanger:bankerchanger@postgres:5432/bankerchanger` | Full Postgres DSN |
| `REDIS_URL` | `redis://redis:6379` | Redis connection string |
| `JWT_SECRET` | `change-me-in-production` | **Change before deploying** |
| `STELLAR_NETWORK` | `testnet` | `testnet` or `mainnet` |
| `STELLAR_RPC_URL` | testnet RPC | Soroban RPC endpoint |
| `PORT` | `3001` | Port the service listens on |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

> **Security**: never commit real secrets. Use a secrets manager (e.g. Doppler,
> AWS Secrets Manager, or GitHub Actions secrets) in non-local environments.

---

## 6. Run database migrations

Once the stack is up, apply migrations inside the service container:

```bash
docker compose -f docker-compose.service.yml exec service npm run migrate
```

---

## 7. Useful commands

```bash
# Tail logs for all services
docker compose -f docker-compose.service.yml logs -f

# Tail logs for the service only
docker compose -f docker-compose.service.yml logs -f service

# Open a psql shell
docker compose -f docker-compose.service.yml exec postgres \
  psql -U bankerchanger -d bankerchanger

# Open a redis-cli shell
docker compose -f docker-compose.service.yml exec redis redis-cli

# Rebuild after a code change
docker compose -f docker-compose.service.yml up --build service

# Stop and remove containers (keep volumes)
docker compose -f docker-compose.service.yml down

# Stop and remove containers AND volumes (clean slate)
docker compose -f docker-compose.service.yml down -v
```

---

## 8. Non-root user inside the container

The `packages/service` Dockerfile runs the Node process as `appuser` (UID 1001)
rather than root. This means:

- The process cannot write outside `/app`.
- If you bind-mount a host directory into the container for hot-reload, make sure
  the host path is owned by UID 1001 or set `user: "1001"` in your override
  compose file.

---

## 9. Hot-reload override (optional)

For development you can mount the `src/` directory and run `ts-node-dev` instead
of the compiled bundle. Create a `docker-compose.service.override.yml`:

```yaml
services:
  service:
    volumes:
      - ./packages/service/src:/app/src:ro
    command: ["npm", "run", "dev"]
    user: "1001"
```

Then start with:

```bash
docker compose -f docker-compose.service.yml \
               -f docker-compose.service.override.yml up
```

---

## 10. Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| `port is already allocated` | Another process uses 5432, 6379, or 3001 | Stop the conflicting process or change the host port in the compose file |
| Service exits with `ECONNREFUSED` to Postgres | Postgres health check not passing yet | Run `preflight.sh`; check `docker compose logs postgres` |
| `permission denied` writing to `/app` | Container running as non-root but host-mount owned by root | `chown 1001:1001 <mount-path>` on the host |
| `npm ci` fails during build | stale lock file or network issue | `docker compose -f docker-compose.service.yml build --no-cache service` |

---

## See also

- [GETTING_STARTED.md](./GETTING_STARTED.md) – full stack with frontend and indexer
- [architecture.md](./architecture.md) – system overview
- [observability.md](./observability.md) – metrics, logging, tracing
- [runbook.md](./runbook.md) – operational playbook
