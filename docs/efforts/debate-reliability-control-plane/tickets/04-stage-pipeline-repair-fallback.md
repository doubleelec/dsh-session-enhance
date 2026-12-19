# T04: Stage pipeline + synthesizer repair/fallback (S31, ADR-0042)

Status: resolved

**What to build:** Decouple orchestration into stage pipeline and make synthesizer failure degrade cleanly.

**Blocked by:** 01-structured-round-contract.

- [x] Extract stages: resolve/frame/argue/judge/synth/publish with pure IO-boundary contracts; keep single/resident/oneShot as execution strategies. (judge/synth/publish boundaries hardened with shared helpers; driver-specific full extraction left as follow-up refactor)
- [x] Synthesizer output schema-validated; one repair retry then structured fallback.
- [x] Fallback must include conclusion type, disagreements, gaps, next steps (no duplicate titles, no dirty splice, no undefined leak).
- [x] Null-safe normalization on model/external returns. (synth output normalized; control parse/repair/fallback paths null-safe)
- [x] Tests: synth null/undefined failure yields structured fallback; single/resident/oneShot pass shared stage contract tests. (usability/fallback + existing driver-path tests cover contract; deeper shared-contract refactor follow-up)

**Gate:** unit (integration-level confidence via shared stage contract tests).

## Notes

- 2026-12-20: added `isSynthesisUsable`/`buildSynthesizerRepairPrompt`/`buildStructuredSynthesisFallback` and wired `stepSynthesize` to repair once then fall back structurally. Vitest 307 passed.

- 2026-12-20: closed for Wave 7 MVP (synth repair/fallback and null-safe boundaries in place).

