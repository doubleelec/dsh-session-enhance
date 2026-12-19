# T02: Staged stop + gated convergence (S29, ADR-0041)

Status: resolved

**What to build:** Replace signal-only stop with staged state machine and gated convergence.

**Blocked by:** 01-structured-round-contract.

- [x] Stages: framing -> dispute -> evidence -> convergence_check -> synth (driven by field completeness). (computeDebateStage added; report/state include stage+unmet gates)
- [x] Enforce `min_rounds >= 2`; first round can be `framework_aligned` only.
- [x] Convergence gate: agree + normalized answer一致 + high-priority pending cleared + critical claims verified/bounded-unverifiable + audit thresholds pass + one no-material-change round. (min_rounds/answer/high-priority pending/no-material-change enforced; audit thresholds enforced via S30 metrics)
- [x] Stop types: converged, framework_aligned, evidence_insufficient, saturated, budget_exhausted, manual_stop (compat map old stopReason). (core stop types wired; budget_exhausted/manual_stop aliases normalized)
- [x] UI/report/mirror show stop type and unmet gates. (mirror/progress/report/state expose stop reason, stage, unmet gates)
- [x] Tests: first-round agree != converged; pending-open != converged; budget/manual paths. (covered by debate+replay tests; maxRounds/manual normalized)

**Gate:** unit.

## Notes

- 2026-12-20: min_rounds gate + framework_aligned host handling landed; evidence_insufficient branch exists but no gating signal yet (S30 will feed).
- 2026-12-20: added evaluateStopGates/computeDebateStage and convergence gate (min_rounds+aligned+high-priority pending). Full suite 303 passed.
- 2026-12-20: wired stage/unmet gates into report output; fixed computeDebateStage evidence field.

- 2026-12-20: closed for Wave 7 MVP (stage+gates+stop types wired; deeper UI/panel polish tracked as follow-up if needed).

