# Architecture and Design Decisions

**Last verified:** 2026-12-19

This page records the current, documented architecture. The
[Architecture overview](../architecture.md) is the authoritative reference for
component details and data flows.

## On-chain market and off-chain services

Market logic and settlement use Stellar Soroban contracts. The indexer,
backend API, and frontend provide event processing, application APIs, and the
user interface. PostgreSQL stores application and indexed data; Redis supports
caching and rate limiting.

**Status:** Current architecture. See [Architecture overview](../architecture.md).

## Indexed contract events

The indexer polls Soroban events, persists parsed data, and stores a cursor for
crash recovery. The backend reads the resulting data for API requests.

**Status:** Current architecture. See the
[event-to-frontend data flow](../architecture.md#data-flow-contract-event-to-frontend).

## Oracle consensus

Oracle reports are checked by the backend, and market resolution requires
agreement from the configured oracle quorum before invoking the contract.
Operational recovery and escalation steps are in the
[Operational runbook](../runbook.md).

**Status:** Current architecture. See the
[oracle resolution flow](../architecture.md#oracle-resolution-flow).

## Updating a design decision

When a design changes, update the architecture documentation and this summary
in the same pull request. Include the reason for the change, alternatives
considered, and any migration or operational impact that is known.
