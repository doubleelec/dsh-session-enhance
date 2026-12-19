# T02: Staged stop + gated convergence (S29, ADR-0041)

Status: in_progress

**What to build:** Replace signal-only stop with staged state machine and gated convergence.

**Blocked by:** 01-structured-round-contract.

- [~] Stages: framing -> dispute -> evidence -> convergence_check -> synth (driven by field completeness). (computeDebateStage added; not yet surfaced in state/UI)
- [x] Enforce `min_rounds >= 2`; first round can be `framework_aligned` only.
- [~] Convergence gate: agree + normalized answer一致 + high-priority pending cleared + critical claims verified/bounded-unverifiable + audit thresholds pass + one no-material-change round. (min_rounds/agree/answer/high-priority pending enforced; audit thresholds pending S30)
- [~] Stop types: converged, framework_aligned, evidence_insufficient, saturated, budget_exhausted, manual_stop (compat map old stopReason). (framework_aligned/evidence_insufficient/maxRounds/manual/convergence/saturation wired; budget_exhausted alias/manual compat still pending)
- [~] UI/report/mirror show stop type and unmet gates. (text/mirror updated for framework_aligned/evidence_insufficient; unmet gates not surfaced)
- [~] Tests: first-round agree != converged; pending-open != converged; budget/manual paths. (first-round + high-priority pending covered; budget/manual pending)

**Gate:** unit.

## Notes

- 2026-12-20: min_rounds gate + framework_aligned host handling landed; evidence_insufficient branch exists but no gating signal yet (S30 will feed).
- 2026-12-20: added evaluateStopGates/computeDebateStage and convergence gate (min_rounds+aligned+high-priority pending). Full suite 303 passed.
