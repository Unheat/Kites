# Releasing Kites

**Scope:** version bumps, release notes, tagging, packaging, and publishing an extension release.
Enforcement lives in `scripts/release/check-notes.mjs`, CI, and `.github/workflows/release-notes.yml`.

## 1. Prepare the release branch

Work from a branch based on `main`. Keep the version in **both** sources identical; packaging and the
release checker fail when they diverge:

- `package.json`
- `manifest.json`

```bash
git switch -c release/vX.Y.Z origin/main
npm version X.Y.Z --no-git-tag-version
# update manifest.json's version with the same value
```

## 2. Write the notes from the template

Copy [docs/releases/TEMPLATE.md](../releases/TEMPLATE.md) to `docs/releases/vX.Y.Z.md`. Required
sections are `Highlights`, `What changed`, and `Full changelog`; all five change categories must be
present, and `Upgrade notes` is added only when users or operators must act. Every merged PR and
material direct commit since the previous tag must appear in a category with a PR or commit link.
Install steps belong in the README and test results in CI/PRs, so `Install` and `Verification`
sections are rejected.

Rules the checker enforces:

- no H1 in the body (the title belongs in GitHub's title field);
- no placeholders (`TODO`, `TBD`, `vX.Y.Z`, lorem ipsum);
- `Highlights` has at least one bullet;
- all five categories `Added`, `Changed`, `Fixed`, `Removed`, `Security` are present and each has bullets with PR or commit links;
- every change bullet carries a PR or commit link, and every category has at least one PR link;
- `Upgrade notes`, when present, has at least one bullet;
- `Install` and `Verification` sections are rejected;
- `Full changelog` contains a GitHub compare link ending at the released version;
- the title is `Kites vX.Y.Z — <headline>`;
- the checked-in filename matches the version;
- `package.json` and `manifest.json` match `--version`.

```bash
npm run release:check -- --version X.Y.Z
```

CI runs `npm run release:check -- --current`, so a version bump without matching notes fails before merge. The same check runs again whenever a GitHub release is published or edited.

## 3. Verify before tagging

Run the gates that cover the release, then package:

```bash
npm test
npm run lint
npm run build
npm run e2e:all        # or npm run e2e for a docs/test-only release
npm run docs:check
npm run release:check -- --version X.Y.Z
npm run release:test   # validator edge cases
npm run package        # kites-vX.Y.Z.zip
```

Commit the version bump and notes, open a PR, and merge it. Do not tag a commit that is not on
`main`.

## 4. Publish

Title convention: `Kites vX.Y.Z — <short, concrete headline>`, stored as the note's
`release-title` metadata. Publish through the validated wrapper rather than calling `gh` directly:

```bash
git tag -a vX.Y.Z -m "Kites vX.Y.Z"
git push origin vX.Y.Z
npm run release:publish -- --version X.Y.Z
```

`release:publish` re-runs the note validator, requires `HEAD` to equal the tag, a clean working tree,
and a `kites-vX.Y.Z.zip` whose `manifest.json` version matches, and only then calls
`gh release create` with the metadata title and note file verbatim. Use `--dry-run` to inspect the
command.

The published body is re-validated by `.github/workflows/release-notes.yml` using the validator on
`main`, so older tags are held to the current contract. If that workflow fails, edit the release
notes and publish again; the release stays visible but the check records the defect.

## 5. After the release

Upload `kites-vX.Y.Z.zip` in the Chrome Web Store dashboard (the store version may trail the GitHub
tag). `docs/README.md` and `docs/development/ci-cd.md` link here; no additional checklist lives in
`AGENTS.md`.
