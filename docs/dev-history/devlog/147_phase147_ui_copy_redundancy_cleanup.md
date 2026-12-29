# Devlog 147: UI copy redundancy cleanup — one label per meaning

- **Date:** 2026-12-28
- **Feature/Task:** KITE-102 on base `38166879` (PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Apply the one-label-per-meaning rule across the popup Settings, the engine list and the
adjacent Studio surfaces: a section heading must not be repeated as a field label, and a
composite label must not say the same thing twice ("Free · no quota" → "no quota").

## Root causes

1. **Heading repeated as row label.** `SettingsView.tsx` rendered `SettingsSection title`
   plus a `SettingsRow label` for the same single control: `Language` + `Interface Language`,
   `Sound` + `Sound Effects`, and `Selection` + `Manual Selection Method`.
2. **Section title repeated by its only child.** The Shortcuts section rendered the
   `Shortcuts` heading above a `Keyboard Shortcuts` disclosure button.
3. **Synonym stacks in labels.** `settings.engines.freeNoQuota` / `freeNoQuotaSuffix` said
   `Free · no quota`; `settings.history.autoDelete` said `Auto-delete History` under the
   `History` heading; `settings.queue.maxCapacity` said `Max Queue Capacity` under `Queue`;
   `popup.storyContext.featureLabel` said `Enable Story context` under the `Story context`
   heading; Studio export said `Combined (Both)`; Page Info said `Bold (Enabled)`,
   `Regular (Unbold)` and `Off (No Inpaint)`.
4. **Accessible names depended on the removed labels.** The Language and Sound selects and
   the Selection toggle were named by their visible row labels, so removing the labels
   without replacement would have left them unnamed.

## Implementation

1. **Language** — `SettingsView.tsx` renders the `#ui-language` select directly inside the
   `Language` section with `aria-label={t('settings.language.section')}` and keeps
   `aria-describedby="ui-language-detected"` while auto. `settings.language.label` removed.
2. **Selection** — removed the `Manual Selection Method` span; the Hover / Persistent
   container is `role="group"` with `aria-label={t('settings.selection.title')}` and each
   button carries `aria-pressed`. `settings.selection.manualMethod` removed.
3. **History** — `settings.history.autoDelete` → `Auto-delete` (vi `Tự động xóa`,
   zh-CN `自动删除`); the label stays because "Auto-delete" is not in the heading.
4. **Sound** — removed the `SettingsRow` label; the `#sfx-policy` select and its `FieldHint`
   sit in a row with `aria-label={t('settings.sound.title')}`. `settings.sound.sfx` removed.
5. **Shortcuts** — removed the `SettingsSection title`; the `Keyboard Shortcuts` disclosure
   button (`settings.shortcuts.heading`) is the only label. `settings.shortcuts.title` removed.
6. **Engine list** — `settings.engines.freeNoQuota` → `no quota`,
   `freeNoQuotaSuffix` → ` · no quota` (vi `không tính hạn mức`, zh-CN `不占配额`). Rendering
   is unchanged: Google Translate shows `no quota`, local rows show
   `[WEBGPU] ~2 GB · no quota`.
7. **Queue** — `settings.queue.maxCapacity` → `Max Capacity` (vi `Dung lượng tối đa`,
   zh-CN `最大容量`); the slider's overriding `aria-label` (`settings.queue.maxCapacityAria`)
   is removed so the visible `<label htmlFor="max-queue-capacity">` names it.
8. **Story context** — `popup.storyContext.featureLabel` → `Enable` (vi `Bật`,
   zh-CN `启用`); added `popup.storyContext.featureToggleAria` (`Enable Story context`,
   vi `Bật Bối cảnh truyện`, zh-CN `启用故事背景`) for the switch's `aria-label` in
   `StoryContextSection.tsx`.
9. **Studio** — `studio.modals.exportTranscript.combined` → `Combined` (vi `Kết hợp`,
   zh-CN `合并`); `studio.tools.pageInfo.boldEnabled` → `Bold`, `regularUnbold` → `Regular`,
   `labels.inpaintOff` → `Off` (vi/zh-CN updated).
10. **Catalogs** — all eight catalogs `src/locales/{en,vi,zh-CN,ja,ko,es,pt-BR,id}.json`
    keep exact key parity at 1324 leaf keys (was 1328 on main after KITE-101 and the custom API
    token limits; five unused keys removed, one added). The five KITE-101 catalogs received the
    same label changes after the branch was rebased onto `4773f5b1` and again onto `38166879`.
11. **Tests** — RED commit `d99961b1` updated `EngineSelectionPanel.test.tsx`,
    `SettingsView.test.tsx`, `StoryContextPanel.test.tsx`, `PageInfoSettings.test.tsx` and
    added `ExportTranscriptModal.test.tsx`; the new assertions require the new copy and the
    absence of the old redundant copy.
12. **Docs** — `docs/architecture/i18n.md` (1324 leaf keys), `docs/architecture/frontend.md`
    (Selection toggle wording), `docs/architecture/overview.md` and `docs/fullplan.md`
    (`Max Capacity` wording, Phase 147).

## Evidence

- RED baseline `d99961b1`: `npx vitest run src/popup/components/EngineSelectionPanel.test.tsx
  src/popup/components/SettingsView.test.tsx src/popup/components/StoryContextPanel.test.tsx
  src/studio/modals/ExportTranscriptModal.test.tsx src/studio/tools/PageInfoSettings.test.tsx`
  → 26 failed / 74 passed.
- GREEN targeted (rebased onto `38166879`): the 5 UI files plus `i18nCatalogs.test.ts`,
  `i18n.test.ts`, `i18nSurfaces.test.tsx` and `uiLanguages.test.ts` → 9 files, 218 tests passed.
- `npm test`: 183 files, 4346 tests passed.
- `npm run lint`: 0 errors, 93 warnings.
- `npm run build`: exit 0.
- `npm run docs:check`: undocumented 794 (baseline 880, delta -86); shape violations 0;
  legacy param-tag-missing 118 on 117 symbols (new 0, removed 5).
- `npm run docs:api`: exit 0; HTML generated.
- `npm run e2e`: 3/3 passed (smoke-load 1.8s, gg-translate 14.3s, settings-matrix 36.9s).
- Renders: 10 PNGs at 320px × 2x (engines, engines-open, reading, advanced, story-context ×
  light/dark) in `~/.capy/artifacts/captain-kites/renders/KITE-102/`; all inspected. The
  Language section shows only the heading and select, the engine list shows `no quota` and
  `· no quota`, Reading shows `Auto-delete` and the unlabeled Sound select, Advanced shows
  `Max Capacity`, and Story context shows `Enable`.

## Roadblocks

Judge-pr round 1 rejected two items: `Enabled` was a state claim while the switch defaults
off (fixed to the imperative `Enable`), and the queue slider's `aria-label`
(`Max queue capacity`) no longer contained the visible `Max Capacity` label text (fixed by
dropping the overriding `aria-label` and removing `settings.queue.maxCapacityAria`).
Round 2 rejected a stale 1311 leaf count in this devlog (fixed). After KITE-101 merged
(`4773f5b1`) the branch was rebased onto main, the devlog was renumbered from 145 to 146
(145 is UI languages), and the same label changes were applied to the five new catalogs.
Round 4 verified the rebased worktree but rejected because the published PR was still the
old head with a stale body; the rebased head was force-pushed and the PR body updated. Then
#160 merged (`38166879`) adding devlog/Phase 146 (custom API token limits) and five catalog
keys; the branch was rebased again, the devlog renumbered to 147, the fullplan entry to
Phase 147, and the catalogs now hold 1324 leaf keys.

## Decision

One label per meaning: when a section heading already names the only control, the control
takes its accessible name from the heading (`aria-label`, `role="group"` + `aria-pressed`)
instead of a second visible label. Composite labels keep only the distinguishing word
(`no quota`, `Auto-delete`, `Max Capacity`, `Enable`, `Combined`, `Bold`, `Regular`, `Off`).
Explanatory parentheticals that add information (`Off (Original B&W)`, `Global (All Bubbles)`)
and self-contained Studio tool-panel labels stay; they are reported, not changed.
