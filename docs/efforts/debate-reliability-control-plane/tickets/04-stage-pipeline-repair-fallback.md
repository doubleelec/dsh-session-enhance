# T04: Stage pipeline + synthesizer repair/fallback (S31, ADR-0042)

Status: in_progress

**What to build:** Decouple orchestration into stage pipeline and make synthesizer failure degrade cleanly.

**Blocked by:** 01-structured-round-contract.

- [~] Extract stages: resolve/frame/argue/judge/synth/publish with pure IO-boundary contracts; keep single/resident/oneShot as execution strategies. (synth boundary hardened; full stage extraction pending)
- [x] Synthesizer output schema-validated; one repair retry then structured fallback.
- [x] Fallback must include conclusion type, disagreements, gaps, next steps (no duplicate titles, no dirty splice, no undefined leak).
- [~] Null-safe normalization on model/external returns. (synth output normalized; broader stage outputs pending)
- [~] Tests: synth null/undefined failure yields structured fallback; single/resident/oneShot pass shared stage contract tests. (usability/fallback unit tests added; driver contract tests pending)

**Gate:** unit (integration-level confidence via shared stage contract tests).

## Notes

- 2026-12-20: added `isSynthesisUsable`/`buildSynthesizerRepairPrompt`/`buildStructuredSynthesisFallback` and wired `stepSynthesize` to repair once then fall back structurally. Vitest 307 passed.
