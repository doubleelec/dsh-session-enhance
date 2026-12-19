# T03: Audit signals drive control (S30, ADR-0041)

Status: resolved

**What to build:** Make audit metrics control flow, not just display.

**Blocked by:** 02-staged-stop-gated-convergence.

- [x] Compute/normalize metrics: citation hit rate, verifiable-evidence rate, hallucinated-pointer rate, missing-section rate, pending-close rate.
- [x] Judge uses thresholds: below line -> supplement/clarify round; persistent failure -> evidence_insufficient stop. (audit-blocked blocks convergence; persistent block escalates to evidence_insufficient; supplement hint injected into focus block)
- [x] Suspicious pointer/low hit blocks convergence.
- [x] Persist metric snapshot per round; expose in state/report.
- [x] Tests: low-hit triggers supplement; hallucinated pointer blocks convergence; thresholds configurable with safe floor. (pointer + low-citation blocking tests + threshold normalization + replay baseline)

**Gate:** unit.

## Notes

- 2026-12-20: added RoundMetrics/computeRoundMetrics/normalizeAuditThresholds, round.metrics persistence, audit-blocked gates in evaluateStopDecision, and focus-block supplement hint. Vitest 305 passed.

- 2026-12-20: closed for Wave 7 MVP (metrics drive judge; config-surface wiring can be a follow-up).

