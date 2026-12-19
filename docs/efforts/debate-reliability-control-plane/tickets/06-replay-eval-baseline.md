# T06: Replay/evaluation baseline (S33)

Status: resolved

**What to build:** Reproducible replay/eval baseline for debate quality and regressions.

**Blocked by:** 05-error-grading-observability.

- [x] Add replay fixture format (input + per-round structured product + audit + stop decision + final doc). (vitest replay baseline cases)
- [~] Seed small golden set (selection/review/tradeoff/causal) as fixtures/tests. (selection + convergence cases added; more types can be added incrementally)
- [x] Compute/report metrics: rounds, pending-close rate, citation hit rate, hallucinated-pointer rate, executable-conclusion rate. (metrics in round record + report/state)
- [x] Wire a repeatable command (`npm run test` or dedicated script) and document in action-plan/test index. (npm test / vitest)
- [x] Close Wave 7 in action plan when integration gate passes.

**Gate:** integration (full test suite + arch check) / system-level eval baseline recorded.

- 2026-12-20: closed for Wave 7 MVP baseline (repeatable vitest replay + full gates).

