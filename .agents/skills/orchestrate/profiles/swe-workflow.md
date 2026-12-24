---
name: swe-workflow
kinds: [bug, feature, refactor]
workflow: swe-workflow
gates: [plan, pr]
helpers: [judge-plan, judge-pr]
---

# swe-workflow profile

Run `.agents/skills/swe-workflow/SKILL.md` in the lane; it owns the F2P Red,
implement and judge phases. Gates: `plan` (`judge-plan`) and `pr` (`judge-pr`).
