## Code Exploration Rules
Search with `rg` (ripgrep) before `grep` or whole-file reads — e.g. `rg -n "pattern" src/`; read only the lines you need. If your harness has subagents, `research` (web, `~/scratches/reference`) and `explore-code` (planning/analysis) are defined in `.agents/subagents/`.

# Workspace Instruction Profile: Kites (Spatial Image & Manga Translator)

## Hard Rules vs Review Guidance
Gate-enforced rules fail in lint (`.oxlintrc.json`), tests, `docs:check`, `docs:api`, build, or CI/pre-push. Hard do-nots with no script check (`extends`, `instanceof` downcasts, engines on popup state, `STORAGE_KEYS`, force flags) are enforced in review. Size, complexity, naming and comment style are review guidance, not gates; TSDoc shape is the exception, checked by `docs:check` per [docs/doc_guide.md](docs/doc_guide.md). The 300/250-line rule is guidance; never add line limits to lint.

## Quick Verification
Install/dev, one test, full suite, lint, docs gates, build (more: [setup.md](docs/development/setup.md), [testing.md](docs/development/testing.md)):
```bash
npm ci && npm run dev
npx vitest run src/path/to/file.test.ts
npm test
npm run lint && npm run docs:check && npm run docs:api
npm run build
```

## 0. Critical Code Writing
When unsure, check official docs or the web — don't guess.

## 1. Engineering Approach
*   **Lead the Architecture**: don't blindly follow a request that violates best practice or adds needless complexity; propose the simpler path and search for the established solution.
*   **Proactively Correct**: flag error-prone approaches immediately (DOM libraries in service workers, premature heavy databases, missing CORS handling), explain *why* they fail, and give the correct approach.
*   **Explain the "Why"**: for non-obvious Web APIs (`IndexedDB`, `Offscreen Documents`, `postMessage`), Chrome Extension mechanisms and React patterns, state the reasoning, constraints and what they solve.

## 2. Git Management
*   **Proactive Commits**: commit at each stable checkpoint (e.g. passing build) with a descriptive message; never one giant end-of-change commit.
*   **Branching**: branches for risky experiments or structural refactors; otherwise clean, descriptive commits on the working branch.
*   **NO FORCE FLAGS**: never `git add -f` / `git push -f`. Respect `.gitignore`; resolve rejected pushes normally.

## 3. Architecture & Code Quality
*   **Clean & Expandable Foundation (OCP)**: modular code, no hardcoded UI/backend services; interfaces let Local/OpenAI/Cloud swap without a rewrite; core abstractions must not need replacing (YAGNI).
*   **Leverage Existing Solutions**: search standard libraries before custom logic. If a fast, lightweight, well-maintained library clearly beats custom code for complex logic, use it — don't reinvent the wheel or hand-roll complex logic just to avoid a dependency; but never add a dependency for what a few lines or an already-installed package can do. Check MV3 CSP compatibility first: libraries that rely on `eval`, `new Function` or dynamic code import (e.g. `opencv.js`) cannot be used unless their internals are changed.
*   **Performance vs UX**: prefer the efficient modern approach (`MutationObserver` over polling, CSS Anchors over JS math) when there is no trade-off; if it costs a feature or UX, stop and ask.
*   **Docstrings**: follow [docs/doc_guide.md](docs/doc_guide.md) for depth by layer (full TSDoc on exported `src/offscreen/**` and `src/shared/**` symbols; brief frontend docs; script/test headers). `npm run docs:check` checks the undocumented-symbol baseline (880, may only shrink) and TSDoc shape rules — not TSDoc everywhere.
*   **No Magic Numbers**: named constants at the top of the file with explanatory comments.
*   **Centralized Storage Keys**: every `chrome.storage.local` key lives in `STORAGE_KEYS` (`src/shared/constants.ts`); never hardcode raw keys in background, popup, offscreen or content scripts.
*   **Single Source of Truth & DRY Catalogs**: no duplicated option/tier/strategy lists between UI and handlers; one canonical catalog per configurable capability in `src/shared/`:
    1. **Definition**: single typed array/record; export the invariant type via `(typeof CATALOG)[number]['id']`.
    2. **UI**: derive choices from the catalog; never re-declare literals.
    3. **Validation**: validators, route guards and status checks derive valid sets from the catalog.
    4. **Exhaustive matching**: factories and strategy routers use exhaustive typing so a missing handler fails at compile time.
    5. **Entry-Point Parity**: when page pipeline and Studio route share an offscreen operation, each forwards the same explicit settings object; offscreen never substitutes global popup state for a passed setting. New tiers/fields go in the shared catalog and parity helper, not one route only.

### 3.1 Advanced OOP & Subsystem Boundaries
1. **No Inheritance for Code Reuse**: `extends` is prohibited across ML models or distinct domain entities. Extract shared algorithms (64px patch bucketing, tensor normalization) into helpers or composed runners. `AotInpaintEngine` must NOT extend `LamaBaseInpaintEngine`; compose `OnnxSessionRunner`.
2. **No Downcasting / `instanceof` Leaks (LSP)**: managers never `instanceof` a concrete engine to reach unexposed methods; declare that method on the engine or a capability interface.
3. **Decouple Engines from UI State (ISP)**: `ITranslationEngine`, `IInpaintEngine`, `IBubbleEngine` never import or receive `PopupState`; pass only primitives or config inference needs.
4. **Decompose God Files (> 300 lines, review guidance — not a lint gate)**: no new logic in `src/content/index.tsx` or `src/background/index.ts`; extract features (hover listeners, image replacement, message routing) into modules under 250 lines.
5. **Parse at the Boundary**: validate messages and storage payloads once on entry to background/offscreen. In core services, no defensive `?.` or silent `try/catch` swallowing corruption — let unexpected errors fail fast.

### 3.2 Pure Code, Measured Thresholds, Optional Tiers
Pure-code donor-ML reproductions keep the same invariant; thresholds come from measurements; no feature may depend on an opt-in tier (`BubbleDetectionMode: 'off'` default). Why: [ADR-012](docs/decisions/ADR-012-pure-code-invariants-and-optional-tier-independence.md).

## 4. Defensive Coding & Error Boundaries
*   **Impact Analysis**: after changing code, a signature, schema or state flow, inspect every referencing site and dependent module.
*   **Boundary vs Internal**: outer boundaries (DOM events, runtime messaging, user input, network, storage reads) get `try/catch`, null checks and graceful messaging so the host page never crashes. The algorithmic core (geometry, typesetting reflow, tensor formatting, orchestrators) asserts preconditions and fails fast; never mask corruption with empty fallbacks.
*   **Targeted Logging**: `console.log` for state transitions, `console.error` for failures, at critical junctions; no spam in tight loops (DOM observers).

## 5. Documentation
Docs start at **[`docs/README.md`](docs/README.md)**; the rulebook is **[`docs/doc_guide.md`](docs/doc_guide.md)**. Read it and run its session checklist; this file points, it does not duplicate.
*   `npm run docs:check`, `npm run docs:test`, `npm run docs:api` must pass like `npm test`.

## 6. Testing Strategy
*   **Backend Over Frontend**: UI needs visual checks, not unit tests, unless logic is complex.
*   **Mandatory Backend Tests**: architecture and orchestrators (`TranslationManager` waterfall, fallback chains, parsing) need tests proving graceful failure without manual QA.
*   **Useful Unit Tests Only** (Vitest under `src/`): every test must fail when its behavior breaks. One test per behavior (`it.each` for near-identical cases); cut mock-echo, existence-only and constant-recheck tests. Assert observable output, state and errors — not calls. Hunt edge cases (empty, null, invalid, boundary `0`/`1`/max/negative, fallback, retry, async failure), not happy-path copies. A fix's test fails before it and passes after. Coverage map: [testing.md](docs/development/testing.md).
*   **Browser e2e follows one convention**: registry, shared harness, real-pointer user path, engine-job assertions — [docs/development/e2e-testing.md](docs/development/e2e-testing.md). `npm run e2e` is the core suite and runs before push.
*   **Translation changes need real-browser measurement**: `npm run gate:translation` ([rule and tolerance](docs/development/translation-gate.md), enforced by `.github/workflows/translation-gate.yml`).
*   **Measured edges are recorded, not remembered**: check [known-limitations.md](docs/development/known-limitations.md) before calling a limitation "known".

## 7. Skill Activation
*   `/ponytail` for code changes (simplest working solution).
*   `/impeccable` for frontend/UI implementation or fixes.

## 8. Donor Porting Strategy (Cotrans / XianScan / Koharu / etc.)
General rule for any donor source under `scratches/reference/`: read donor code first; never invent what a donor already solves; flag anything taken from outside its pinned tree. For Cotrans, use `scratches/reference/cotrans-2023` (pinned `39fb606`) as ground truth to match cotrans.touhou.ai. Do NOT use `scratches/reference/cotrans` (upstream main; 2025 updates cause font-size inflation). Fall back to cotrans only for logic missing from the 2023 tree, and flag it. Recreate: `cd scratches/reference/cotrans && git worktree add ../cotrans-2023 39fb606`.

Mapping rules:
*   **Pure Math → Pure Math**: geometry, vector logic, polygon scaling become pure TypeScript math.
*   **Library → Library**: use our equivalent where it exists (`clipper-lib` for OpenCV/Shapely); Chrome extension CSP forbids dynamic code import, so e.g. `opencv-js` is unusable.
*   **Library → Custom JS**: for heavy or unavailable library functions, write efficient custom JS.

## 9. Altering Existing Code & Workarounds
Keep and migrate explanatory docstrings/comments when restructuring; delete them only with the retired logic.

### Workarounds & Upstream Mitigations
*   **Preserve** non-standard patterns, odd casts and file handling marked `WORKAROUND`, `HACK` or with upstream links; they bypass library bugs.
*   **Reuse** established workaround patterns when touching the same library/function.
*   **Document new ones**: inline `# WORKAROUND: [upstream failure] -> [why this works]`, plus root cause and affected modules in `docs/development/workarounds.md` or the devlog.

### Key Invariants
Read **[`docs/development/workarounds.md`](docs/development/workarounds.md)** before touching the Vite/CRXJS build config, runtime messaging, SPA image replacement, or neural inpainting; do not copy its invariants here.

## 10. Cloudflare Worker Pre-Deploy Testing
Never deploy directly to production. Follow the ladder in [docs/development/ci-cd.md §6](docs/development/ci-cd.md#6-cloudflare-worker-deployment-worker): worker tests (`npm --prefix worker test`) and typecheck, isolated staging, version candidate, then production only after those pass and with explicit authorization. A version upload is not a private sandbox.

## 11. Strict Confidentiality & Clean-Room IP Rule
*   **NEVER name, cite or link commercial reference extensions, their products, sites, authors or URLs** in docs, devlogs, commits, READMEs or code comments — naming them creates copyright/DMCA/IP risk.
*   Use neutral descriptors: "commercial web extension donor pattern", "standard web reader layout reference", "established scanlation lettering workflows".

## 12. Community Standards & Templates
Templates are the single source of truth: [PR template](.github/pull_request_template.md), [issue templates](.github/ISSUE_TEMPLATE/). Edit the templates; do not copy their sections here.

<!-- orchestrate:start --> For multi-lane work, follow `.agents/skills/orchestrate/SKILL.md`. <!-- orchestrate:end -->
<!-- deps:start --> Dependency updates: follow docs/development/dependency-updates.md. <!-- deps:end -->
