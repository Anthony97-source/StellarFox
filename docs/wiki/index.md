# Internal Wiki

The wiki is maintained in this repository as Markdown. It is available offline
after cloning the repository, searchable with local tools, and versioned with
Git. The linked operational and engineering guides remain the source of truth;
the wiki organizes them and adds concise team references.

**Last verified:** 2026-12-19

## Search

From the repository root, search wiki pages and the linked documentation:

```bash
rg -n -i --glob '*.md' 'search terms' docs/wiki docs
```

In VS Code, use **Search in Files** and set the files-to-include filter to
`docs/**/*.md`.

## Common tasks

- [Common development and operations tasks](common-tasks.md)
- [Getting started](../GETTING_STARTED.md)
- [Contributing](../contributing.md)
- [API rate limits](../api-rate-limits.md)

## Troubleshooting

- [Troubleshooting guide](troubleshooting.md)
- [Operational runbook](../runbook.md) — incident diagnostics and response
- [Observability guide](../observability.md) — metrics, logs, and alerts
- [API error codes](../ERROR_CODES.md)

## Operational procedures

- [Operational runbook](../runbook.md) — oracle failures, treasury limits,
  contract pauses, disputes, and RPC outages
- [Getting started](../GETTING_STARTED.md) — local environment and service
  health checks

Follow the authorization and verification steps in the runbook before
performing any production or on-chain operation.

## Design decisions

- [Architecture and documented design decisions](design-decisions.md)
- [Architecture overview](../architecture.md)

## Team knowledge

- [Maintaining the wiki](maintaining-the-wiki.md)
- [Contributing guidelines](../contributing.md)
- [Implementation notes](../IMPLEMENTATION_SUMMARY.md)

## Version history

Wiki changes are reviewed and committed with the code they document. See the
repository's Git history for a page's revisions:

```bash
git log --follow -- docs/wiki/common-tasks.md
git show <commit>:docs/wiki/common-tasks.md
```

Clone the repository with its history to browse and search these pages offline.
