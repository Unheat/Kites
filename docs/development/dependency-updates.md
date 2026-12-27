# Dependency Updates

**Scope:** how Dependabot pull requests are triaged and merged.
Config lives in [`.github/dependabot.yml`](../../.github/dependabot.yml).

## Configuration

- Three weekly update entries: root npm (`/`), worker npm (`/worker`), and GitHub Actions (`/`).
- Minor and patch updates are grouped into one PR per entry (`minor-and-patch`, `actions`).
- Major updates for core dependencies are held with `ignore` rules until a migration is planned.
  Current deferrals and their tracking issues are documented inline in `.github/dependabot.yml`.

## Triage rules

- **Patch / minor:** merge when CI is green.
- **Major:** never auto-merge. Triage each PR:
  - CI green and the changelog shows a compatible upgrade -> merge.
  - CI red -> it is a migration task: open an issue, close the Dependabot PR, and add an
    `ignore` rule for that major referencing the issue.
- **Coupled peer dependencies:** land together in one upgrade PR (for example `onnxruntime-web`
  and `onnxruntime-node`, or a toolchain whose packages share peer ranges).
- **Ignore rules:** only for conscious deferrals, each with a comment stating the reason or the
  tracking issue. Never ignore a package just to silence a failing PR.
- **Security updates:** Dependabot security updates are separate from scheduled version updates
  and are prioritized in repository settings; handle them first.

## Deferred majors

- `linebreak` 1.x -> 2.x — tracked in TRN-2.
- `@ai-sdk/google` 3.x -> 4.x — tracked in TRN-1.
