<!-- dsh-session-enhance README -->

# Session Enhance — dsh-session-enhance

> Self-maintained by [doubleelec](https://github.com/doubleelec) · npm package: `@doubleelec/dsh-session-enhance` · plugin id: `elec-session-enhance` (host `session.start`, client slots: `shell.overlay` / `conversation.input.right` / `settings.section`).
> License: MIT · DSH-native plugin (host `lib/index.js` + web bundle `lib/client.js`).

[![License](https://img.shields.io/github/license/doubleelec/dsh-session-enhance)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/doubleelec/dsh-session-enhance)](https://github.com/doubleelec/dsh-session-enhance/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/doubleelec/dsh-session-enhance)](https://github.com/doubleelec/dsh-session-enhance)

> **Turn an open-ended question into a structured argument map.** Session Enhance adds a deliberation panel to the DeepSeek Harness Web UI: a composer `⚔ 辩论` button opens a dialog, and a host-driven **builder / challenger / synthesizer** pipeline runs in the background — mutual-blind open, serial rounds with a pending-items focus ledger, and a final five-piece map plus a decision summary that lands in the chat and on disk.
> Deliberation is the only user-facing function. (Legacy cross-repo task modules remain in-tree as frozen code with no entry; see ADR-0038.)

## Why Session Enhance

- **Three roles, not one chat** — a builder lays out candidate answers with confidence, a challenger steel-mans then attacks with four kinds of holes (uncovered dimensions / scenarios / un-evidenced claims / contradictions), and a synthesizer who never argued produces the map. Disagreement is kept, not smoothed.
- **It stops on gates, not vibes** — minimum rounds, convergence, saturation and evidence-insufficient gates (ADR-0041) plus a pending-items focus ledger (v4) decide when to stop; a round that only repeats is detected, not celebrated.
- **It writes to disk** — the conclusion summary is mirrored into the chat for the decision maker, and a full conclusion document lands at `<workspace>/.debate/<date>-<slug>.md` so it survives context compression; reload by id after a host restart.
- **It survives refreshes** — panel polling auto-recovers a running debate after a page reload; the debate bubble stays on screen and can be reopened from the active list.
- **Domain-agnostic method** — a switchable `MethodologySpec` (default `munger-v1`: a five-question decision baseline — big problem & hard constraints / same-caliber quantification / inverse failure modes / cross-disciplinary checks / joint causation) is injected into all three roles; set `methodology: none` for a free-debate control baseline. No industry metrics are hard-coded.
- **Safe by construction** — tool allowlists per role (6 for debaters, 3 for the synthesizer), scope-local guards, a per-session fork so the parent conversation stays clean, and host-side `targetCwd` validation before the run starts.

## 🖥 Screenshots

<!-- TODO: add real screenshots under assets/screenshots/ -->

## Features

- 🗣 **Deliberation panel** — composer `⚔ 辩论` button opens a dialog: three model routes + max rounds (1~20, default 5; above 20 clamps with a trace in progress); question/type/lenses/background are inferred from the current session at run time. Empty composer still opens the panel so you can type the question there.
- 🧠 **Automatic inference** — `classifyQuestion` picks selection / review / tradeoff / causal and seeds lenses; session context is extracted and capped (4000 chars) as background the debaters must obey.
- 🔁 **Two drivers, one protocol** — resident debaters (default, mutual-blind open, serial rounds) and a single-thread fork (one forked session, alternating turns); both fall back automatically on failure, with the failure chain recorded.
- 📊 **Five-piece map** — lenses / arguments / grounding / disputes / gaps, rendered as Markdown, plus a decision summary written for a non-participant decision maker (term expansion, no bare citation numbers, executable next steps).
- 🧾 **Conclusion on disk** — `<workspace>/.debate/<date>-<slug>.md` with the full transcript and map; `reportRel` is persisted on the record.
- 🛑 **Stop & recover** — a single Stop key halts the debate and the parent turn while keeping records; interrupted state is persisted and the panel can reopen the result.
- ⚙️ **Settings section** — `settings.section` slot contributes deliberation preferences.
- 🧪 **Governed** — 354 vitest cases + 35 governance/invariant cases, `arch_engine.py check` ALL CLEAR, version truth checks on both bundles.

## Quick Start

### Install from npm

One command installs the full plugin — no build step, no config changes. The npm package ships a native host half (`lib/index.js`, routes under `/dsh-session-enhance/api/*`) **and** a browser bundle (`lib/client.js` via `dsh.plugin.json`).

```bash
dsh plugin --profile web add -w @doubleelec/dsh-session-enhance@latest
```

(or use the install button in the DSH market). After install, a **`⚔ 辩论` pill** appears in the composer's right side; restart or hard-refresh the web UI if needed. This is the zero-config, no-build path.

> ℹ️ **pnpm note**: modern pnpm (9/10) refuses to add a dependency at the workspace root (`ERR_PNPM_ADDING_TO_ROOT`), hence the `-w` flag above. Alternative: create `~/.dsh/profiles/web/.npmrc` containing `ignore-workspace-root-check=true`.

> ⚠️ **Common misconception**: a listing alone never auto-installs anything — users still click install. The full UI appears after install (native bundle — no boot errors).

### Usage

1. Type (or paste) your open-ended question in the composer, then click **`⚔ 辩论`** — the text is prefilled as the seed question and editable in the panel; an empty composer still opens the panel.
2. Configure the three model routes (builder / challenger / synthesizer) and max rounds (1~20, default 5) in the dialog.
3. Click **start** to place the order; the host drives open → rounds → synthesize in the background. Watch progress by panel polling — no trigger phrases needed.
4. On completion the panel shows the transcript, the decision summary and the full result map; the conclusion document is written to `<workspace>/.debate/<date>-<slug>.md`.
5. Use **Stop** to halt mid-run (records are kept); reopen a finished debate from the active list after a refresh.

## Version

Current version **v0.15.6** — deliberation-only presentation; finished debate bubble survives session switches, page refreshes and host restarts, and is restored only until manually closed; route registration unbound on plugin disable/re-enable (ADR-0048), version check aligned with DSH's official running-vs-installed restart semantics (ADR-0047); methodology is a switchable `MethodologySpec` (`none` / `munger-v1`), with a controlled `none` vs `munger-v1` evaluation. See `docs/action-plan.md` and `docs/efforts/scripted-debate-architecture/evaluation-2026-12-30.md`.

## Development

```powershell
# 1) Install dependencies (first time)
npm install

# 2) Build (lib/ is what DSH actually loads)
npm run build

# 3) Unit tests
npm test

# 4) Dev loop: copy this repo into the dev profile (3091)
#    afterwards: npm run build + refresh 3091

# 5) Ship to prod (3080): one elevation. Test on 3091 first — the script's
#    preflight gate runs before installing and refuses when a declared
#    @deepseek-ai/* range is not satisfied by the installed runtime or the
#    web profile holds a hoisted copy at a differing version (either breaks
#    DSH startup). -PreflightOnly runs just the gate.
powershell -ExecutionPolicy Bypass -File scripts/setup.ps1
```

## Domain docs

- `GLOSSARY.md` — terminology (authoritative, includes cross-repo task vocabulary).
- `docs/adr/` — settled decisions (deliberation ADR-0001~0046; task merge ADR-0025~0038).
- `docs/architecture.md` — the single architecture description for the whole project.
- `docs/action-plan.md` — live delivery ledger and resume point.

## Roadmap

Focused on the read path (turning an open-ended question into a decision-ready argument map). The cross-repo task track is parked.

**Done ✅**

- [x] v0.1 core: builder / challenger / synthesizer on a single-thread fork, five-piece map
- [x] Mutual-blind open + serial rounds with a pending-items focus ledger (v4)
- [x] Stop gates: min rounds / convergence / saturation / evidence-insufficient (ADR-0041)
- [x] Conclusion document on disk + mirror into the chat (v4)
- [x] Panel polling recovery across refreshes; debate bubble on screen
- [x] Domain-agnostic five-question decision baseline (ADR-0045) as a switchable `MethodologySpec` (ADR-0046, `none` / `munger-v1`)
- [x] Controlled `none` vs `munger-v1` evaluation with offline audit (2026-12-30)

**Parked backlog** (do when real demand shows up)

- `rounds[].methodologyAudit` as an observed, non-gating metric (spec §3.3)
- `agenda-v1`: agenda-driven rounds with a session-level answered/pending ledger
- Structured round contract deeper extraction; client-side polish

## License

[MIT](./LICENSE)
