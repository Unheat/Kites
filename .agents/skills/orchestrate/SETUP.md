# Outer-loop setup guide (one harness, one project)

This is a guide, not a skill: it is not listed in any thread's skill preview and
costs no always-on context. Load it only when the user points to it, for example:
"Read `.agents/skills/orchestrate/SETUP.md` and set up `capy` for this project."

Set up the outer loop in one project for the harness the user names. Do the safe
steps directly. Stop and ask the user before a complex or risky workaround.

## Where config lives

- **Harness binding: once per harness.** Canonical files live in the workflow
  source repo at `.agents/skills/orchestrate/harnesses/<id>.yaml`. Install
  copies them into a project unchanged. Do not write a second binding per
  project and do not edit the copy by hand; change the harness once in the
  source repo. A workspace can hold bindings for several harnesses at once:
  they share one project install, and each skill call reads only its one named
  binding file. No "active harness" file is written.
- **Worker profiles: once in the workflow source repo** at
  `.agents/skills/orchestrate/profiles/`. Install copies them with the skill.
- **Project setup: per project.** Install writes `.agents/skills/orchestrate/`
  (including this guide), missing profile skills (`swe-workflow`, `judge-plan`,
  `judge-pr`, `research`), one `AGENTS.md` pointer, the `.workflow/` ignore line and the
  launcher. It is safe to run again: matching files are reported as already up
  to date, never duplicated. For a known harness in a new project, one install
  command is enough for the repo part:
  `bun <workflow-repo>/.agent/scripts/orchestrate.ts install --target <project>`
  from the workflow source repo. Run this guide to check it or for app steps.
- **App and account settings: per harness account in the app.** Examples:
  Capy Captain/crew rules, Capy MCP, Freebuff trust. This guide hands the user
  text or steps; it never writes app settings. A Capy Captain belongs to one
  project, so paste Captain rules once for each new project's Captain.

## Inputs

- Harness id: the kebab-case name the user gave (`freebuff`, `capy`).
- Target project: the path the user gave, or the current git top level.
- No harness id: ask which harness id (`freebuff`, `capy`, or another installed
  id). Read no binding file until the user names one. If you must show choices,
  list file names only, never their contents. Never guess the harness from
  installed apps, folders, environment or process name.

## 0. Check if already set up

Check this first, before reading docs or editing files. When the installed
launcher exists, run:

```bash
.agents/skills/orchestrate/bin/orchestrate install --target <target> --dry-run
```

The installer dry-run is the single check for project files. It compares the
managed skills, profile skills, launcher, `AGENTS.md` pointer and `.gitignore`
without writing. The repo part is already set up when all of these are true:

- every entry in `actions` ends with "already up to date", "already in place"
  or "already present";
- `agentsAction` and `gitignoreAction` are both `unchanged`;
- `.agents/skills/orchestrate/harnesses/<id>.yaml` exists;
- the launcher `--help` exits 0.

If the launcher does not exist or the dry-run shows a change, continue to step
1. The real installer fills only missing or stale pieces.

If the repo part is complete, do not run the real installer and do not edit or
re-copy any file. Run the step 5 checks that apply, then report:

- **Freebuff** (no app step): `Result: already set up`, `Changed: none`, and
  the next step from step 5.
- **Capy**: repo checks cannot see Captain Drive. If the user has confirmed
  the Captain rules for this project's Captain, report `Result: already set up`
  and `Changed: none`. Otherwise report
  `Result: set up with user action pending`, `Changed: none`, and include the
  Captain paste text from step 5.

## 1. Read the harness facts

Read these before you decide anything:

- `.agents/skills/orchestrate/harnesses/<id>.yaml` (missing = no config yet).
  Read only this binding file; do not open or compare other harness bindings.
- If a reference path below is not in the target project (the installer
  copies only the skills, not `docs/` or `specs/`), read it from the workflow
  source repo: the path used by the installed launcher, or ask the user for the
  source repo path. If no copy is available, continue with the binding and
  `SKILL.md`/`worker.md` from the project and mark the rest "not verified".
  Do not stop just because docs or specs are absent.
- `.agents/skills/harness-protocol/SKILL.md` harness notes, and
  `docs/references/harness-primitives.md`.
- `specs/016-outer-layer-orchestration/spec.md` (FR-015, FR-016, FR-017) and
  the notes listed in `docs/research/README.md`.
- For `freebuff`: `docs/research/2026-12-19-worker-session-depth-and-transports.md`
  and `freebuff --version` / `freebuff --help` when available.
- For `capy`: `docs/research/2026-12-24-capy-thread-captain-orchestration.md`
  and, when online, the official docs: `docs.capy.ai/subagents`, `/captains`,
  `/threads`, `/skills`, `/projects`, `/api-reference/overview`.

Separate documented facts from assumptions. Anything not observed in this run
stays "not verified".

## 2. Inspect the project

Collect and state:

- `git rev-parse --show-toplevel`, current branch, `git status --short`, current
  base commit. Not a git repo -> stop and ask; worktrees need git.
- `AGENTS.md` exists? Does it already contain the
  `<!-- orchestrate:start -->` pointer? Any conflicting rules?
- `.agents/skills/`: which of `orchestrate`, `swe-workflow`, `judge-plan`,
  `judge-pr` exist?
- `.gitignore` already ignores `.workflow/`?
- Existing `.workflow/` runs and worktrees: keep them; never delete or merge.
- Test, lint and typecheck commands, and whether the project will run code
  tasks (`swe-workflow` profile) or only docs/research (`direct`).
- Dirty tree: install is safe, but tell the user the installed skills must be
  committed before the first real run so lane worktrees contain them.
- Check `git check-ignore` on the installed skills: if `.gitignore` ignores
  `.agents/skills/*`, tell the user to add `!.agents/skills/<name>/` for each
  installed skill before committing; never use `git add -f`. The installer
  reports this as `profile skill <name> is ignored by .gitignore; add
  !.agents/skills/<name>/` in `actions`; it never edits the whitelist itself.

## 3. Pick the binding and helper mode

A known harness with a binding file reuses that binding; do not create a second
config for it, and leave other harness bindings in the workspace alone. A
harness with no binding file is a new harness: go to step 4 before writing
anything.

| Harness | Chief | Worker per lane | Worker start | Helper mode | Why |
|---|---|---|---|---|---|
| `freebuff` | current Freebuff session | fresh Freebuff TUI session via tmux | `session` / `tmux` | `session` | CLI 0.2.39 worker exposes no subagent tool; the adapter starts each profile helper as a fresh top-level session through a file exchange |
| `capy` | one Captain per project | fresh crew thread (own context and machine) | `account` / `thread` | `subagent` | Captain creates crew threads; each thread starts its own helper subagents, default nesting depth 3 (Settings -> Threads, range 1-8) |

General rules when the table has no row:

- The worker can start nested helpers by tool or registered name -> `subagent`
  or `registry`.
- The worker cannot start helpers, but the orchestrator can host fresh helper
  sessions -> `session` (worker writes request JSON, reads result JSON; see
  `worker.md`). This mode needs judge skills installed in the repo.
- Neither path exists -> `inline` is self-audit only. It never counts as an
  independent judge. Ask the user before choosing it for `swe-workflow`.
- Worker transport: fresh top-level process -> `session` (tmux or cli);
  long-lived worker thread created by the chief -> `account` + `worker.start:
  thread`; pre-existing accounts -> `account` + `worker.handles`.

If the best setup needs a binding field, adapter code or harness behavior that
does not exist yet, go to step 4 before editing.

## 4. Hard cases: stop and ask first

Do not act yet when the workaround needs any of these:

- a new binding field, transport, adapter or other code change;
- installing helper skills that are not in the source repo, or overwriting a
  local skill;
- login, credentials, API keys, quota or money;
- app-managed config (Capy Drive, Captain/crew rules, MCP settings, Freebuff
  trust or account settings);
- dropping from an independent helper gate to `inline` self-audit;
- an unknown harness or a capability you cannot verify from docs or a probe;
- two setups with a real cost or risk difference.

Report back with this exact shape, then wait for the answer:

```text
Decision needed - <harness> setup in <project>

What I found: <2-4 short facts with file or doc evidence>
Why this needs you: <one or two sentences>
Options:
A. <name> - <what changes>; cost/limit: <...> (recommended)
B. <name> - <what changes>; cost/limit: <...>
C. <name> - <what changes>; cost/limit: <...>
Recommendation: <one sentence: option and why>
What I need from you: <answer, key, or action>
```

Never pick silently. Never stall without a question.

## 5. Install and prepare

Only after no hard case blocks you:

1. Run the installer dry-run, then the real install. Use the installed launcher
   `.agents/skills/orchestrate/bin/orchestrate install --target <target>` when it
   exists, else from the workflow source repo
   `bun .agent/scripts/orchestrate.ts install --target <target>`. Add
   `--dry-run` first. One command copies `.agents/skills/orchestrate/` (with the
   canonical harness bindings, profiles and this guide), copies missing profile
   skills (`swe-workflow`, `judge-plan`, `judge-pr`, `research`) when found in the source
   repo, adds one marked pointer line to `AGENTS.md`, ignores `.workflow/`, and
   writes the helper launcher. It keeps an existing profile
   skill that differs from the source and reports it; it never deletes files
   or duplicates pointers. Re-running after success reports unchanged actions;
   if so, report `Result: already set up`.
2. Profile skills: verify the target has `.agents/skills/swe-workflow/`,
   `.agents/skills/judge-plan/`, `.agents/skills/judge-pr/` and
   `.agents/skills/research/`. If the installer
   reported one as missing from the source repo, copy it from its own source
   (for example the swe-workflow repo or `.agents/dormant`) when available; if
   not, name it as a user action in the report. Report drift in an existing
   skill; do not overwrite it silently. Helper mode `session` requires the
   helper skills (judge-plan, judge-pr, research) to be present and committed in the target repo, because the
   adapter loads helper skills only from the main repo copy, never from a
   worker worktree.
3. Harness specifics:
   - **freebuff**: helper sessions run one at a time and cost model rate x run
     time (Flash Fast = 3x, rounded to the minute; a 2-minute judge is about 6
     allowance-minutes of 30 hours a day). Keep judge prompts short. Do not
     switch to `inline` silently.
   - **capy**: one Captain per project is the chief; project is the context
     boundary. Commit and push repo skills before starting a thread; Capy reads
     `.agents/skills` from the branch the thread starts from, and running
     threads do not see new skills. Capy never reads `.capy/skills`. MCP comes
     only from Settings -> MCP & plugins or plugin `mcp.json` (`harness mcp
     export capy` prints import JSON). Captain Drive is app-managed and outside
     git: do not claim to write it. Hand the user this text to paste into
     Captain settings -> Instructions:
     - `AGENTS.md`: "You are the chief for {project}. Follow
       `.agents/skills/orchestrate/SKILL.md` with binding `capy`. Use crew
       threads as lane workers; give each one a brief, branch/PR and report file.
       Never merge; ask me before any merge."
     - `CREW.md`: "You are a lane worker. Read
       `.agents/skills/orchestrate/worker.md` and the dispatch brief. Do the
       lane work in your worktree and open a PR; start helper subagents only
       as the profile allows, and report done/blocked/stopped with evidence.
       Never merge."
     Unless the user confirms these rules are already applied, use
     `Result: set up with user action pending` and include this text.
     There is no local runner adapter for `transport: account`: the Captain
     runs the loop natively; `orchestrate run --harness capy --dry-run` still
     checks the plan flow, and a real local run stops with a clear message. The
     Capy API (`https://api.capy.ai/api/v1`, `CAPY_API_KEY`, `POST /threads`
     with `requestId`, `projectId`, `message`) can drive threads later; ask
     before using a key or writing an adapter.
4. Do not commit, push or merge unless the user asks. Tell the user to commit
   the installed skills before the first real run; if `.gitignore` ignores
   them, add the negation lines first.
5. Verify what you can: the named binding file present and valid (do not open
   other bindings); installed files, pointer count 1, `.gitignore` line;
   launcher `--help`; markdown frontmatter `name` + `description` (Capy skips a
   repo skill without both). If the target
   has a plan file, run `orchestrate validate --plan <file>`; only then run
   `orchestrate run --harness <id> --plan <file> --dry-run` and report events
   and evidence ids. Do not start a real worker unless the user asks.

## 6. Report back

End with this report:

```text
Setup report - <harness> in <project>

Result: <set up | already set up | set up with user action pending | stopped>
Chosen config: <id> (read only .agents/skills/orchestrate/harnesses/<id>.yaml); helper mode <mode> - <one-line reason>
Workarounds and cost: <none, or what changed and its limit>
Changed: <files/actions, or none>
Checks: <commands and observed results>
Not verified: <live worker/helper run, Capy UI/Drive, quota, etc.>
Next: <one command or user action>
```

Reading a file is not live proof. Never claim a judge ran, a Capy rule was
applied, or a worker passed unless you saw it in this run.

## Edge cases

- Unknown harness or missing binding: report what docs exist and ask for the
  binding facts; do not invent primitives. If another harness binding exists in
  the workspace, still stop; never fall back to it or merge bindings.
- Two harnesses in one workspace: the install is shared and setup runs per
  harness id; Freebuff can report `already set up` while Capy keeps Captain
  rules pending. No active-harness file.
- Two harnesses at the same time: each run uses its own harness id and runId,
  with separate `.workflow/runs/<runId>/` and worktrees. Never overwrite
  another run's artifacts or share a worker session.
- Missing binary, tmux or git; expired login; low quota; offline: stop and put
  the fix or wait time in the decision report.
- Already set up: report `already set up`, `Changed: none`, no re-copy and no
  second config. If only a stale file or pointer is wrong, the installer
  repairs just that piece and reports it.
- Existing install, stale pointer, repeated marker, custom `AGENTS.md`: let the
  installer update only its own marked line; report every other change.
- Existing profile skill differs from source: installer keeps it and reports
  drift; show the difference to the user and do not overwrite it.
- Project copy of a harness binding differs from the source repo: the source
  repo file is canonical. Run install to refresh the managed skill copy; do not
  add a second binding in the project.
- Installer reports `keep extra harness binding <file> (not in source repo)`:
  a project-only binding exists. The source repo is canonical; show it to the
  user and ask before removing or moving it. Do not use it as a second config.
- `swe-workflow` missing from the workflow source clone (it is gitignored and
  installed by its own setup): install reports `profile skill swe-workflow not
  found in source repo; skipped`. Copy it from the swe-workflow checkout or
  `setup.sh`, rerun install, or report `set up with user action pending` if it
  is still missing. Do not claim a code-task setup is complete without it.
- Missing/renamed profile skills, or a helper skill absent in the main repo:
  the helper result says "helper skill not installed in the main repo";
  install and commit it in the target repo.
- Dirty worktree, detached HEAD, existing worktrees/runs: keep user work; tell
  the user what must be committed or checked out.
- Capy multi-repo or lazy repo, thread branch snapshot, nesting setting below
  the needed depth, `.capy/skills` present by mistake: name it in the report.
- Never: bypass server policy, fork a CLI, edit app-managed settings, weaken a
  gate silently, claim `inline` is independent, delete worktrees, or merge.
