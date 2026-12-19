# Debate Reliability Control Plane Spec

Status: claimed

## Problem Statement

The debate subsystem (`src/debate/` + `src/host/` + deliberation wiring in `src/index.ts`) is prompt-driven with regex parsing and heuristic stop rules. Real runs show controllability/verification gaps: 1-round "converged" with unresolved critical gaps, malformed/dirty fallbacks, and audit signals that are recorded but do not control flow. Wave 7 upgrades the generic debate architecture (not topic-specific prompts) per ADR-0040~0042.

## Solution

Deliver a staged control-plane upgrade:
- S28 structured round contract + schema repair retry (ADR-0040)
- S29 gated stop state machine + stop-type split (ADR-0041)
- S30 audit signals drive supplement/evidence-insufficient decisions (ADR-0041)
- S31 stage pipeline decoupling + synthesizer repair/structured fallback (ADR-0042)
- S32 error grading/observability (ADR-0042)
- S33 replay/evaluation baseline (ADR-0040~0042)

## Decisions

- Control truth is structured `control` data; markdown is render/projection only.
- Rule-first judge; model may propose repair/supplement text but cannot declare convergence.
- `min_rounds >= 2`; first round may be `framework_aligned`, never `converged`.
- Repair once for schema/synth failures, then degrade structurally (never fabricate convergence, never leak raw undefined).
- Keep single/resident/oneShot as execution strategies behind one stage contract.
- Cross-tasks frozen (ADR-0038): no task routes/menu/model-list changes.
- Backward compatibility: old records remain readable; new records carry schema/protocol version.

## Open Questions

- Exact audit thresholds (citation hit / unverifiable pointer / missing-section / pending-close rates) — set conservative defaults in S30, calibrate in S33.
- Whether verifier is a separate role or a judge subpass — default judge subpass; split only if contract tests demand.

## Out of Scope

- Topic-specific ETF/data fixes.
- Cross-tasks feature work.
- New external services/databases.

## Testing Decisions

- Unit/gate per ticket via `npm run test` (vitest) + targeted new tests; full suite before ticket close.
- Governance: `python D:\Users\Elec\.dsh\skills\arch\core\arch_engine.py check` after architecture-impacting changes.
- Integration (spec): full `npm run test` + `arch_engine.py check` green after S33; replay fixture/golden cases added in S33.
- No automatic commit/push of unrelated dirty files; only ticket-relevant files.

## Further Notes

- Plan owner: `docs/action-plan.md` Wave 7 (S28-S33).
- ADRs: 0040 structured round contract, 0041 staged stop/gated convergence, 0042 judge-verifier/repair pipeline.
- Architecture: `docs/architecture.md`, `docs/architecture-debate.md`.
