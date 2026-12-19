# T02: Staged stop + gated convergence (S29, ADR-0041)

Status: pending

**What to build:** Replace signal-only stop with staged state machine and gated convergence.

**Blocked by:** 01-structured-round-contract.

- [ ] Stages: framing -> dispute -> evidence -> convergence_check -> synth (driven by field completeness).
- [ ] Enforce `min_rounds >= 2`; first round can be `framework_aligned` only.
- [ ] Convergence gate: agree + normalized answer一致 + high-priority pending cleared + critical claims verified/bounded-unverifiable + audit thresholds pass + one no-material-change round.
- [ ] Stop types: converged, framework_aligned, evidence_insufficient, saturated, budget_exhausted, manual_stop (compat map old stopReason).
- [ ] UI/report/mirror show stop type and unmet gates.
- [ ] Tests: first-round agree != converged; pending-open != converged; budget/manual paths.

**Gate:** unit.
