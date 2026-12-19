# T01: Structured round contract + repair retry (S28, ADR-0040)

Status: resolved

**What to build:** Introduce a versioned structured round contract for debate turns so control flow reads machine-validated data instead of regex-only free text.

**Blocked by:** none (first Wave 7 ticket).

- [x] Add round control schema/types (schema_version, role/round, framing, answer/agree, pending[] with id/priority/close_condition, claims/evidence refs, concessions, audit fields) in `src/debate/`.
- [x] Parse model output into control+render; on schema/required-field failure run one format-repair retry; record repair_attempted/succeeded.
- [x] Keep markdown render/projection for transcript/UI/report; host/judge reads control. (one-shot/resident/single now propagate parse+repair meta into round records; markdown transcript remains render source)
- [x] Backward-compat: old records (v7) still load/render; new records persist schema_version. (legacy parse + normalizeStopReason compat; schemaVersion field added to round records)
- [x] Tests: contract parse, repair retry, compat replay of old record, malformed input downgraded (no fake convergence).

**Gate:** unit (vitest targeted + full `npm run test`) + `arch_engine.py check` if docs/manifest touched.

## Notes

- 2026-12-20: S28/S29 slice landed (commits 40d4b41/8be02b1/9b7bc0d/4c57325). Remaining S28: propagate repair meta through resident/single/round records and persist schema_version explicitly; then mark resolved.
- 2026-12-20: S28 closed. Added `schemaVersion` on round records and propagated repair/parse metadata through one-shot + resident/single step paths into `recordRoundAndJudge`/persisted rounds. Gates: vitest 302 passed, arch_engine check ALL CLEAR.
