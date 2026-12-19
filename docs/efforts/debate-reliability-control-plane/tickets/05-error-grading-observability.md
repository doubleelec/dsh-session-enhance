# T05: Error grading and observability (S32, ADR-0042)

Status: in_progress

**What to build:** Classify failures and make them diagnosable.

**Blocked by:** 04-stage-pipeline-repair-fallback.

- [x] Error grades: retriable / degradable / fatal; attach stage, error_code, attempt, repair_attempted. (classifier + session/report/state wiring; attempt/repair fields available)
- [~] Persist error record in session/report; UI shows actionable next step (retry/new session/fix config). (session/report/state persisted; UI action text still pending)
- [~] No raw exception object/undefined in user-facing text. (normalized in classifier; needs broader audit)
- [~] Tests: injected stage failures map to correct grade/action; report contains codes. (tests pending)

## Notes

- 2026-12-20: added classifyDebateError + session.errorRecord persist/report/state exposure; synth failure now carries graded record.

**Gate:** unit.
