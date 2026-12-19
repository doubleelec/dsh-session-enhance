# T03: Audit signals drive control (S30, ADR-0041)

Status: pending

**What to build:** Make audit metrics control flow, not just display.

**Blocked by:** 02-staged-stop-gated-convergence.

- [ ] Compute/normalize metrics: citation hit rate, verifiable-evidence rate, hallucinated-pointer rate, missing-section rate, pending-close rate.
- [ ] Judge uses thresholds: below line -> supplement/clarify round; persistent failure -> evidence_insufficient stop.
- [ ] Suspicious pointer/low hit blocks convergence.
- [ ] Persist metric snapshot per round; expose in state/report.
- [ ] Tests: low-hit triggers supplement; hallucinated pointer blocks convergence; thresholds configurable with safe floor.

**Gate:** unit.
