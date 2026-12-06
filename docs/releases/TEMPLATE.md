<!-- release-title: Kites vX.Y.Z — <headline> -->

## Summary

One paragraph in user-facing language: what this release changes and why it matters.

## What changed

Keep only the categories that have entries. Use short, concrete bullets; name the affected
subsystem when it helps.

### Added

- New capability or file users/maintainers can rely on.

### Changed

- Behavior, workflow, or performance change.

### Fixed

- Bug or false-green verification path that is now correct.

### Removed

- Removed surface, script, or dependency.

### Security

- Vulnerability or hardening change.

## Verification

- `npm test`: X files / Y tests passing.
- `npm run lint`: 0 errors (state warnings if non-zero).
- `npm run build`: pass.
- `npm run e2e`: core suite result (or `npm run e2e:all` when extended coverage ran).
- `npm run docs:check`: delta.

## Upgrade notes

- None. Existing settings, storage, and saved jobs remain compatible.
- Otherwise list each action a user must take.

## Install

Download `kites-vX.Y.Z.zip` from this release, unzip it, and load the folder via
`chrome://extensions` → Developer mode → Load unpacked.
