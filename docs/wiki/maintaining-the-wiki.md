# Maintaining the Wiki

**Last verified:** 2026-12-19

## Where content lives

Add or update Markdown pages in `docs/wiki/`. Keep detailed operational and
engineering instructions in their existing canonical guides, and link to them
from the [wiki index](index.md) rather than maintaining a second copy.

## Keep pages current

- Update relevant documentation in the same pull request as a behavior,
  configuration, or operational change.
- Record a `Last verified` date in `YYYY-MM-DD` format when reviewing a wiki
  page against the current implementation.
- Recheck referenced commands, paths, and procedures during that review.
- Remove or clearly mark instructions that are no longer valid.
- Never add credentials, private keys, tokens, or other secrets.

## Review and version history

Review wiki changes through the normal pull request process. Git records who
changed each page and preserves its prior content:

```bash
git log --follow -- docs/wiki/<page>.md
git show <commit>:docs/wiki/<page>.md
```

Use a full repository clone to access history while offline. Search locally
with `rg` as described in the [wiki index](index.md).
