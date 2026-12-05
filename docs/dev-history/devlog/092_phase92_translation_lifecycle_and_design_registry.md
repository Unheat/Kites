# Devlog 092 — Translation Lifecycle Hardening and the By-Design Registry

### Date: 2026-12-05

* **Feature/Task:** Re-audit of the 14-finding audit; queue admission honesty, auto-translate target state, Studio rail freshness, DNR Referer scope, and failure surfaces
* **Ticket/Issue Link:** Internal 14-finding audit (no public issue)
* **Status:** Completed

---

## Objective

A 14-finding audit mixed genuine defects with intentional design decisions. The goal was to re-check
every finding against the repository's own devlogs, specifications, and runtime contracts, fix only
the findings that describe real bugs, and write down the by-design classifications so a future agent
does not re-file them as defects and "fix" them into regressions.

Six findings were real: queue acknowledgements that lied about admission, auto-translate
re-queuing images that were already translated (and hammering a full queue), a Studio page rail that
never refreshed, a DNR Referer rule scoped by substring instead of domain, raw crop error text, and a
blocking `alert()` in the projects dashboard. Four findings were design. The rest were known debt,
an optimization, a documented boundary workaround, or unclassified and unproven.

---

## Current Workflow & Implementation Steps

Each fix landed as its own branch and pull request, stacked linearly so every PR diff contains only
its phase. Every phase ran the same gate: failing reproducer, implementation, targeted green,
full suite, lint, production build, diff hygiene.

| PR | Branch | Findings | What changed |
| --- | --- | --- | --- |
| 1 | `fix/queue-admission-contract` | #3 | `queueTranslation` returns `queued` / `duplicate` / `rejected{reason}`. `TRANSLATE_IMAGE` returns an error ack on rejection. Batch responses carry `queuedUrls` and per-URL `rejected` entries; the batch panel paints only admitted URLs and marks rejected cards retryable. `TRANSLATE_CAPTURED_IMAGE` and the crop path use the same admission contract. |
| 2 | `fix/auto-translate-target-state` | #5 | Auto mode skips targets already marked `data-kites-translated`, and retries queue-full rejections with 5s / 10s / 20s backoff through a scheduler that owns its timers and disposes with the effect. |
| 3 | `fix/studio-rail-thumbnail-freshness` | #6 | `PageRail` re-reads on a refresh token. Studio invalidates the composited thumbnail after save, retranslate, and colorize. App bumps a coalesced page revision after uploads, deletes, library adds, and terminal job events. |
| 4 | `fix/dnr-referer-domain-scope` | #12 | The temporary anti-hotlinking rule uses `condition.requestDomains` instead of a substring `urlFilter`; unparseable URLs fetch without a rule instead of a `*` catch-all. |
| 5 | `fix/translation-error-surfaces` | #7, #9 | Crop failures map to queue-full / unreachable-extension / generic retry copy. The dashboard replaces `alert()` with a dismissible inline alert. |

1. **Re-audited the findings.** Checked each claim against the devlog and specification named in the
   finding. Findings 1, 2, 8, and 10 were retracted as design; 13 is known debt; 14 is a documented
   boundary workaround; 11 is an optimization; 4 remains undocumented and unclassified.
2. **Extracted the queue decision.** The duplicate window (15s) and capacity formula moved into
   `src/background/queueAdmission.ts` unchanged, so the admission contract could be unit-tested
   without a live service worker. The crop path now shares the same capacity and rejection copy.
3. **Made auto-translate state explicit.** The effect no longer relies only on mutations it watched:
   the translated marker on the source/surface image is authoritative. Queue-full retries are owned
   by a scheduler with explicit disposal, so a late messaging callback cannot schedule a retry after
   auto mode is turned off.
4. **Gave the rail a freshness contract.** The rail is not remounted (that would discard collapse and
   export-menu state); it reloads when a token changes. Thumbnail invalidation happens before the
   token bump so the reload cannot read the old blob URL.
5. **Scoped the Referer rule.** `requestDomains` matches the request's own host and subdomains, not
   lookalike origins or a hostname embedded in a path or query string.
6. **Rewrote failure surfaces.** The overlay shows a recovery step, not transport or pipeline
   internals; the dashboard no longer blocks the page.
7. **Verified.** New suites: `queueAdmission.test.ts`, `autoTranslateState.test.ts`,
   `PageRail.test.tsx`, `dnrRefererRule.test.ts`, `translationErrors.test.ts`, plus admission
   assertions in `queueResilience.test.ts`. The full suite reports **1,361 tests / 122 files** at the
   end of phase 5.

---

## Roadblocks & Decisions

* **Queue policy was not changed.** Concurrency stays one offscreen pipeline, capacity stays
  `min(10, max(1, concurrency || 3))` for interactive requests and 100 for batches, and a full queue
  still rejects. Only the acknowledgement became truthful.
* **Retries are bounded and selective.** Only a queue-full response is retried automatically
  (3 attempts). Generic pipeline failures release the URL and rely on the hover control's visible
  failure state, avoiding duplicate inference after an accepted request that later times out.
* **Same-language translation stays.** Running the pipeline with unchanged text is a supported way
  to test typesetting and placement without a translation factor. No source/target guard was added.
* **Thumbnail revocation is deferred.** `invalidateJobThumbnail` drops the cache entry immediately but
  waits 2s before `URL.revokeObjectURL`, because a mounted rail or project card can still be
  rendering the old URL while its replacement loads. The earlier immediate-revoke rationale
  (Chromium keeps an already-loaded image rendered) was not verified in a browser; the timeout
  removes that dependency.
* **Audit rounds 1–3 corrected six things.** A retry could be scheduled after effect teardown
  (fixed with a disposable scheduler), the crop path still duplicated the capacity formula and
  rejection string (fixed by sharing them and by returning an honest crop admission), terminal job
  events each triggered a full rail reload (bursts now collapse into one trailing-debounced reload;
  completions spaced by job duration still refresh once so status stays current), the rail could
  cache the raw pre-translation preview forever (terminal job events now invalidate it before the
  reload), and dashboard cards never re-read after completion (they now consume the same revision
  and the deferred revoke keeps their old image alive until the swap).
* **Three test failures pre-date this work.** `cotransDefaultRenderer.test.ts` (2) and
  `studioTypeset.test.ts` (1) fail on the untouched baseline. They are unrelated to these changes
  and were not "fixed" by weakening assertions.

---

## Findings wrongly classified as bugs (read this before re-filing)

| # | Audit claim | Why it is by design | Evidence |
| --- | --- | --- | --- |
| 1 | The 60s per-job timeout is too short and kills legitimate work. | A bounded job budget is deliberate; the timeout releases the queue slot instead of letting one page wedge the pipeline forever. The 2-minute stale reclaim is sized as twice that budget. | Devlog 057 lists the 60s timeout under **Deliberately Skipped**; `SINGLE_JOB_TIMEOUT_MS` and `STALE_JOB_TIMEOUT_MS` in `src/background/index.ts`. |
| 2 | The 2-minute stale reclaimer races live jobs. | Reclaim is the recovery path for a slot whose owner died. A tracked `processing` job is marked error at 60s before it can reach two minutes; only the untimed image fetch can outlive the window. Inference is not cancelled, and that residual risk was accepted. | `docs/development/workarounds.md` §8, Devlog 040, `queueResilience.test.ts` stale-reclamation suite. |
| 8 | Same-language selection should be blocked or skipped. | Same-language runs the real pipeline with effectively unchanged text so typesetting, placement, and rendering can be tested without a translation factor. No target-list filter or hint is intentional. | Project-owner decision recorded in this devlog (2026-12-05); no `source === target` guard exists in `src/`. |
| 10 | The Home tab exposes too few controls. | The Home tab is intentionally a status/entry surface; per-image and per-project controls live in the surfaces that own that state. | Reader/Studio runtime plan §5.1 and Devlog 048. |
| 13 | Dashboard thumbnails generate serially / lazily. | Known performance debt, not a correctness bug: it is Optimization 7 in the runtime plan, deferred on purpose. | [`reader-studio-runtime-improvement-plan.md`](../../development/reader-studio-runtime-improvement-plan.md), Optimization 7. |
| 14 | A boundary workaround is "unclean". | The workaround exists to cross a MV3 boundary that has no direct API. Removing it would break the feature it supports. | Devlog 015 and `docs/development/workarounds.md`. |
| 11 | Batching/lazy work is missing. | An optimization opportunity, not a defect; no incorrect behavior was demonstrated. | Audit re-check; no failing scenario. |
| 4 | Unspecified behavior is wrong. | Unclassified: no documentation or reproducer established intent or failure. Needs evidence before work. | — |

**Rule for future agents:** "by design" does not mean "cannot change". It means do not change it as
part of a bug fix. Propose the change to the user, update the devlog/registry in the same PR, and
verify the behavior the design was protecting. The durable registry lives in
[`docs/development/translation-lifecycle-and-design-registry.md`](../../development/translation-lifecycle-and-design-registry.md).

---

## Next Steps / Key Takeaways

* **Takeaway:** An acknowledgement is a contract. Returning `queued` for a request that was rejected
  moves the failure into the UI, where it looks like a hang instead of a rejection.
* **Takeaway:** DOM markers outlive component state. If a translation is visible in the DOM, auto
  mode must treat that marker as the source of truth, not its own observation history.
* **Takeaway:** Extracting a policy is only half the fix; every caller must use the extraction. The
  first audit round caught the crop path still duplicating the capacity formula.
* **Next action:** Review and merge the five fix PRs in order, then re-run a real-browser pass for
  the crop overlay, batch panel, and Studio rail. The unit suites and production build are green;
  in-browser behavior was not exercised in this environment.
