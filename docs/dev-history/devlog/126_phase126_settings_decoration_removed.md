# Devlog 126: Decorative rules removed from settings panels

**Date:** 2026-12-06

## Objective

Remove the hairline that split the language selectors from the rest of the popup home
(`EngineDropdown`), and the same decorative role everywhere else in the settings surfaces — the
underline under a tool-panel title, and `border-t` rules that separated groups of controls inside
one panel. Structural edges stay: outer card borders, modal and footer action bars, scroll edges and
dropdown menu separators.

The rule used for the sweep: a line that divides two groups of controls inside one surface is
decorative; a line that bounds a scroll container, an action bar or a menu is structural.

## Implementation

21 rules across 15 files:

- popup: the `<hr>` in `EngineDropdown`, the rule above `Crop & Translate Area` in `popup/index.tsx`,
  the footer rule in `AccountCard`, the help rule in `CustomPromptPanel`.
- Studio tools: the title underline in all nine tool panels (`Erase`, `Paint`, `Inpaint`, `Ocr`,
  `Color`, `Typography`, `Warp`, `ImageLayer`, `PageInfo`), two group rules in `ImageLayerSettings`,
  one in `PageInfoSettings`, two in `TypographySettings`.
- projects: two in `ProjectDetailsPane`, one in `LibrarySidebar`.

Spacing was already carried by `pt-*`/`gap`, so no new spacing values were introduced. The only
class change is the removal of `border-*`; padding, radii and colours are untouched.

## Evidence

- `git diff --stat`: 15 files, 20 insertions, 21 deletions.
- `npx tsc -b` exit 0; `npm run lint` 0 errors (54 pre-existing warnings); `npm run build` exit 0.
- Built `dist/` loaded in a Puppeteer Chrome with the extension: at a 320px viewport,
  `document.querySelectorAll('hr').length` is **0** on both Home and Settings, and Settings renders
  all eight headings plus the `1 week` retention option.
- Pixel screenshots could not be captured: `page.screenshot()` hung in that headless session. The
  change is therefore DOM-verified and build-verified, not pixel-verified. The reviewer should
  confirm the spacing on the three surfaces in a normal Chrome.
