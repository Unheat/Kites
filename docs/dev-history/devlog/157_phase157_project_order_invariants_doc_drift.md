# Devlog 157: Fix addJobsToProject customOrder, restore invariant tests, prune doc drift

- **Date:** 2026-12-29
- **Feature/Task:** KITE-129 on base `a8cab618`, rebased onto `19aada8e` (PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Adding jobs to a project must keep every existing member in `customOrder` in its current order and
append only new job ids, even when the stored `customOrder` is an empty array. Restore the #148
invariant guards for storage keys, manifest permissions and display terminology, and remove stale
references to symbols and assets deleted in #140–#149.

## Root causes

1. **Empty `customOrder` treated as present.** `createProject` initializes `customOrder: []`
   (`src/studio/state/projectStore.ts:58`), and `addJobsToProject` used
   `project.customOrder || currentMembers.map((m) => m.id!)` (`:195`). Because `[]` is truthy, a
   project that has linked members but an empty `customOrder` — for example after
   `reorderProjectPages(projectId, [])`, which clears `customOrder` while leaving members linked —
   dropped every existing member from `customOrder`; `removeJobsFromProject`'s cover fallback
   (`filteredOrder[0]`, `:228-232`) could then promote a newly added job. Re-adding an existing
   member also appended a duplicate id.
2. **Deleted invariant tests.** #148 removed `src/shared/constants.test.ts`,
   `src/shared/displayTerminology.test.ts`, and the permission/side-panel assertions in
   `src/shared/manifest.test.ts` as constant re-checks. Those tests guarded release invariants:
   renaming a `STORAGE_KEYS` value resets saved settings, dropping `unlimitedStorage` exposes
   WebLLM weights to eviction, and dropping `sidePanel`/`side_panel` breaks the side panel.
3. **Stale docs after dead-code removals.** #140–#149 removed symbols and assets without pruning the
   prose and baseline that still named them: `extractRawMaskCanvas` in `docs/fullplan.md:151`, four
   deleted symbols in `docs/docstring-shape-baseline.json`, `rectDistance` in
   `THIRD_PARTY_NOTICES.md:48`, and `comic-dialogue.ttf` in `docs/architecture/font-library.md:68`
   (the shipped file is `comic-dialogue.woff`).

## Implementation

1. **Base order and dedupe** — `src/studio/state/projectStore.ts`: `addJobsToProject` treats an
   empty `customOrder` as absent (`project.customOrder?.length ? ... : currentMembers ids`), filters
   undefined member ids, and appends only `jobIds` not already in the base order.
2. **Regression tests** — `src/studio/state/projectStore.test.ts`: adding a job after
   `reorderProjectPages(projectId, [])` keeps existing members in order; re-adding an existing
   member does not duplicate it.
3. **Restored invariant tests** — `src/shared/manifest.test.ts` asserts `permissions` includes
   `unlimitedStorage` and `sidePanel`, `side_panel.default_path === 'sidepanel.html'`, and
   `action.default_popup === 'popup.html'`; `src/shared/constants.test.ts` locks the full
   `STORAGE_KEYS` value snapshot; `src/shared/displayTerminology.test.ts` locks the "Off"
   inpaint/color tier names and forbids "(default)" in OCR tier names.
4. **Doc drift** — dropped `extractRawMaskCanvas` from `docs/fullplan.md`; ran
   `node scripts/check-docstrings.mjs --update` to prune 5 stale baseline symbols (the 4 removed
   symbols plus `runTranslationPipeline`, now documented with `@param`); removed the `rectDistance`
   line from `THIRD_PARTY_NOTICES.md`; changed `comic-dialogue.ttf` to `comic-dialogue.woff` in
   `docs/architecture/font-library.md`; updated the `docs/doc_guide.md` comment-shape backlog counts
   to 117 symbols / 118 occurrences (baseline recorded 2026-12-29) and noted that `--update` also
   prunes removed or fixed symbols.

## Evidence

- RED (before fix): `npx vitest run src/studio/state/projectStore.test.ts` → 2 failed / 45 passed:
  the empty-order case received `[21]` instead of `[19, 20, 21]`; the re-add case received
  `[22, 23, 22]` instead of `[22, 23]`.
- GREEN targeted: same command → 47 passed.
- Restored invariant tests: `npx vitest run src/shared/manifest.test.ts
  src/shared/constants.test.ts src/shared/displayTerminology.test.ts` → 3 files, 6 tests passed.
- `npm test` (Node v22.23.5, post-rebase): 188 files, 4397 tests passed.
- `npm run lint`: 0 errors, 93 warnings (baseline).
- `npm run docs:test`: 5 passed.
- `npm run docs:check`: undocumented 798 (baseline 880, delta -82); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (baseline 117, new 0, removed 0).
- `npm run docs:api`: exit 0; HTML generated at `docs/api`.
- `npm run build`: exit 0.
- `npm run e2e:check`: OK — 10 registered tests follow the e2e convention.
- `npm run e2e` (post-rebase): 3/3 passed (smoke-load 2.1s, gg-translate 14.4s, settings-matrix
  33.6s).

## Decision

An empty `customOrder` is treated as absent: existing member ids form the base order and appending
job ids never duplicates an id already present. The `STORAGE_KEYS` snapshot, manifest
permission/side-panel case and "Off" display labels stay as permanent regression guards even though
they look like constant re-checks. Stale entries in `docs/docstring-shape-baseline.json` are pruned
with `--update` in the same change that removes or fixes the symbol.

## Roadblocks

- `scripts/check-docstrings.mjs` only logs `removed` baseline entries and does not fail on them, so
  the baseline drifted silently after #140–#149. This change prunes the 5 stale entries but does not
  change the gate; failing on stale entries remains an open hardening option.
