# Common Tasks

**Last verified:** 2026-12-19

This page is a quick reference. The linked guides contain the full setup and
testing instructions.

## Start the stack

Configure the required environment files as described in the
[Getting Started guide](../GETTING_STARTED.md), then start the services:

```bash
docker compose up
```

Check which services are running:

```bash
docker compose ps
```

## Check backend health

```bash
curl http://localhost:3001/health
```

The [Getting Started guide](../GETTING_STARTED.md) describes the expected
response and local development alternatives.

## Inspect service logs

```bash
docker compose logs -f backend
docker compose logs -f indexer
```

## Stop the stack

```bash
docker compose down
```

## Run tests

```bash
npm --prefix frontend test
npm run test:integration
```

See the [Contributing guidelines](../contributing.md) for the full test
commands, including backend and contract tests.

## Respond to incidents

Use the [Operational runbook](../runbook.md) for diagnosis and production
procedures. Confirm the target network, market, and your authorization before
running any administrative or on-chain command.
