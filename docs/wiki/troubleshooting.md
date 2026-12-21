# Troubleshooting

**Last verified:** 2026-12-19

Use these checks to narrow down common local and service issues. For production
incidents, follow the [Operational runbook](../runbook.md) and its escalation
protocols.

## Services do not start

1. Check service state with `docker compose ps`.
2. Read the relevant service logs with `docker compose logs <service>`.
3. Confirm the environment files are present and configured using
   [Getting Started](../GETTING_STARTED.md).
4. Check for local port conflicts and available disk space.

## Backend health check fails

Request `http://localhost:3001/health` and inspect the response. The backend
health check includes database and Redis connectivity; use the backend logs
and [Observability guide](../observability.md) to investigate failures.

## A market remains locked or unresolved

Follow the runbook's [oracle failure and unresolved market
procedure](../runbook.md#oracle-failures--unresolved-markets). Verify market
state and oracle activity before taking action. Do not force-resolve, pause, or
cancel a market unless authorized and following the documented procedure.

## Stellar RPC or Horizon is unavailable

Follow the runbook's [RPC node outage procedure](../runbook.md#rpc-node-outages)
and verify the configured network before switching endpoints.

## An API request returns an error

- Look up the response code in [API Error Codes](../ERROR_CODES.md).
- Check applicable limits and retry behavior in [API Rate
  Limits](../api-rate-limits.md).
- For server-side failures, inspect backend logs and the
  [Observability guide](../observability.md).

## Search for another symptom

From the repository root, search all Markdown documentation:

```bash
rg -n -i --glob '*.md' 'distinctive error text' docs
```
