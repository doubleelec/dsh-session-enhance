# T05: Error grading and observability (S32, ADR-0042)

Status: pending

**What to build:** Classify failures and make them diagnosable.

**Blocked by:** 04-stage-pipeline-repair-fallback.

- [ ] Error grades: retriable / degradable / fatal; attach stage, error_code, attempt, repair_attempted.
- [ ] Persist error record in session/report; UI shows actionable next step (retry/new session/fix config).
- [ ] No raw exception object/undefined in user-facing text.
- [ ] Tests: injected stage failures map to correct grade/action; report contains codes.

**Gate:** unit.
