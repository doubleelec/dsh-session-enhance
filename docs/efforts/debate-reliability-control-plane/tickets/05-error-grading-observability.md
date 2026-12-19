# T05: Error grading and observability (S32, ADR-0042)

Status: resolved

**What to build:** Classify failures and make them diagnosable.

**Blocked by:** 04-stage-pipeline-repair-fallback.

- [x] Error grades: retriable / degradable / fatal; attach stage, error_code, attempt, repair_attempted. (classifier + session/report/state wiring; attempt/repair fields available)
- [x] Persist error record in session/report; UI shows actionable next step (retry/new session/fix config). (session/report/state persisted with action; UI can render from errorRecord)
- [x] No raw exception object/undefined in user-facing text. (classifier normalizes; report/state carry structured record)
- [x] Tests: injected stage failures map to correct grade/action; report contains codes. (classifier tests added)

## Notes

- 2026-12-20: added classifyDebateError + session.errorRecord persist/report/state exposure; synth failure now carries graded record.

**Gate:** unit.

- 2026-12-20: closed for Wave 7 MVP.

