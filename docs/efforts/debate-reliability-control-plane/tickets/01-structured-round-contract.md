# T01: Structured round contract + repair retry (S28, ADR-0040)

Status: claimed

**What to build:** Introduce a versioned structured round contract for debate turns so control flow reads machine-validated data instead of regex-only free text.

**Blocked by:** none (first Wave 7 ticket).

- [ ] Add round control schema/types (schema_version, role/round, framing, answer/agree, pending[] with id/priority/close_condition, claims/evidence refs, concessions, audit fields) in `src/debate/`.
- [ ] Parse model output into control+render; on schema/required-field failure run one format-repair retry; record repair_attempted/succeeded.
- [ ] Keep markdown render/projection for transcript/UI/report; host/judge reads control.
- [ ] Backward-compat: old records (v7) still load/render; new records persist schema_version.
- [ ] Tests: contract parse, repair retry, compat replay of old record, malformed input downgraded (no fake convergence).

**Gate:** unit (vitest targeted + full `npm run test`) + `arch_engine.py check` if docs/manifest touched.
