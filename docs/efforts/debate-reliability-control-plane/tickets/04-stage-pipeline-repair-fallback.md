# T04: Stage pipeline + synthesizer repair/fallback (S31, ADR-0042)

Status: pending

**What to build:** Decouple orchestration into stage pipeline and make synthesizer failure degrade cleanly.

**Blocked by:** 01-structured-round-contract.

- [ ] Extract stages: resolve/frame/argue/judge/synth/publish with pure IO-boundary contracts; keep single/resident/oneShot as execution strategies.
- [ ] Synthesizer output schema-validated; one repair retry then structured fallback.
- [ ] Fallback must include conclusion type, disagreements, gaps, next steps (no duplicate titles, no dirty splice, no undefined leak).
- [ ] Null-safe normalization on model/external returns.
- [ ] Tests: synth null/undefined failure yields structured fallback; single/resident/oneShot pass shared stage contract tests.

**Gate:** unit (integration-level confidence via shared stage contract tests).
