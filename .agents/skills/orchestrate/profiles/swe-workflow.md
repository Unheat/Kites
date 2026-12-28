---
name: swe-workflow
kinds: [bug, feature, refactor]
workflow: swe-workflow
gates: [plan, pr]
helpers: [judge-plan, judge-pr, research]
---

# swe-workflow profile

Run `.agents/skills/swe-workflow/SKILL.md` in the lane; it owns the F2P Red,
implement and judge phases. Gates: `plan` (`judge-plan`) and `pr` (`judge-pr`).
`research` is an optional read-only discovery helper for Phase 1 (unfamiliar
external libraries, framework upgrades, non-trivial design decisions); it
returns a cited brief, not a gate verdict.
