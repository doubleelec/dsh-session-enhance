# T06: Replay/evaluation baseline (S33)

Status: pending

**What to build:** Reproducible replay/eval baseline for debate quality and regressions.

**Blocked by:** 05-error-grading-observability.

- [ ] Add replay fixture format (input + per-round structured product + audit + stop decision + final doc).
- [ ] Seed small golden set (selection/review/tradeoff/causal) as fixtures/tests.
- [ ] Compute/report metrics: rounds, pending-close rate, citation hit rate, hallucinated-pointer rate, executable-conclusion rate.
- [ ] Wire a repeatable command (`npm run test` or dedicated script) and document in action-plan/test index.
- [ ] Close Wave 7 in action plan when integration gate passes.

**Gate:** integration (full test suite + arch check) / system-level eval baseline recorded.
