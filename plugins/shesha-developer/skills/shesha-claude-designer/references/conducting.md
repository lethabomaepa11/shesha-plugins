# Conducting — session setup, roles, contracts, fan-out

Everything the conductor establishes once and propagates: the pre-flight, who owns what, the per-dispatch contract, and the parallel/barrier map. The cross-skill session rules themselves (pinned shell, auth-once/BOM-free token, scratch-under-workdir, one gated push path, dispatch contract) are canonical in **`shesha-form-edit/references/contracts.md`** — this file is how the conductor *applies* them across screens.

## Pre-flight (once per session, before ingesting)

Most of the waste in a design run is the same setup repeated per screen. Establish once:

1. **Pinned shell + `<workdir>`** — one interpreter for the whole run (PowerShell tool on Windows, bash elsewhere) and one session scratch dir (`$env:TEMP/shesha-designer/<app-slug>` / `${TMPDIR}/shesha-designer/<app-slug>`); everything transient (blueprints, probes, staged markup, build scripts, run log, token) lives under it. Forward slashes, quoted paths; no `jq` (absent on Windows — parse JSON with `node -e` / `ConvertFrom-Json`). Full rules: contracts.md §1/§3.
2. **Auth once** → cache the token BOM-free at `<workdir>/access-token`; every sub-skill and the playwright smoke read it back; never inline the JWT. Full recipe: contracts.md §2.
3. **Skill root once** — resolve the installed plugin skill root (e.g. `.claude/plugins/cache/<marketplace>/shesha-developer/<version>/skills`) once and record it; never `find`-hunt per use.
4. **Scoped metadata once per entity** — fetch `GetProperties` once, distill to `<entity>.summary.md`, reuse across screens; never read a raw metadata dump inline (can exceed the Read limit).
5. **One consolidated confirmation** — plan + blueprints + cost in one gate (Step 3), not per screen/push; hand sub-skills the headless context block so routine pushes don't re-prompt.
6. **Cost ledger** — append one line per phase to `<workdir>/run-log.md`: `<ISO-timestamp> | phase | agents_dispatched | backend_calls | builds | boots | files_read (flag >50KB) | screenshots`. Consecutive timestamps show which phase ate the wall-clock. Ground truth comes from the harness (`claude -p --output-format json` → `usage` + `total_cost_usd`). Waste signals: agents > one per screen, a 2nd rebuild/boot cycle, >1 screenshot per screen, opening a >50KB seed.
7. **Within-session dedup** — a reference doc read once stays in context; never re-read one this run already loaded.

## Roles

| Skill | Owns | Must NOT |
|---|---|---|
| `shesha-claude-designer` | ingest, comprehend→plan, sequence, gate, verify end-to-end | author form JSON, pick hexes, push |
| `shesha-design-comprehension` | per-screen measured blueprint + placement verification (probe + diff) | author form JSON, pick hexes, push |
| `shesha-form-edit` | structure, CRUD wiring, validation, push, publish; flex-row splits (never `columns`) | apply v7 appearance blocks; pick tokens/hexes |
| `shesha-design-system` | ALL appearance: app theme + per-component v7 blocks + capability matrix; audit | author structure, wire CRUD, push |
| `form-author` (agent) | draft NEW structure markup from a seed; return JSON only | style / apply a theme (dispatching it with a styling prompt is a contract violation), push |

## Contracts

**Designer → comprehension (Step 2, per screen):** provide design source(s) + fidelity tier + screen name + (Tier A) source paths + pinned viewport. Returns `<workdir>/blueprints/<screen>.blueprint.md` (archetype + `layout-tree` + `bindings` + `assertions`) and the saved probe `*.layout.json`.

**Designer → shesha-form-edit (Step 4a, per screen) — "Contract A":** provide the blueprint path, entity modelType (or "resolve from module"), form identity (module + name), the headless backend context, the pinned shell/tool, and `<workdir>` (locates the cached token). Returns: form created/edited (module + name + id), version-profile facts, resolved modelType, pushed/published state, structural-integrity confirmation.

**Designer → shesha-design-system (Step 3 theme + Step 4b style):** provide token set / theme name, the built form, version-profile facts, recipe list. Returns styled JSON (style blocks only, structure untouched) + app-theme changes + role→colour trace — it does NOT push; the styled JSON routes through `shesha-form-edit`.

**Comprehension ↔ form-edit (gate 5a.5, per screen):** after build+publish, re-probe the rendered form, diff against the blueprint `assertions`; each mismatch becomes a routed fix in `shesha-form-edit`'s vocabulary. **Capped at 2 routed-fix iterations** — then a placement report (see the comprehension verification loop).

### Dispatch prompt (Contract A) — every per-screen agent

A dispatched agent does NOT read this skill — the dispatch prompt is its only binding:

> SKILL_ROOT: `<path>`. Pinned tool: **PowerShell tool only** (Windows) — never Bash. `<workdir>`: `<path>` (cached bearer token at `<workdir>/access-token` — reuse it, never re-authenticate). Screen: `<name>`. Blueprint: `<workdir>/blueprints/<screen>.blueprint.md`. Entity modelType: `<type>`. Form identity: module `<module>`, name `<name>`. **Return markup ONLY — NEVER push, NEVER style, NEVER author `columns`.** Write all scratch under `<workdir>`.

Omit any of these and the agent re-picks a shell, re-authenticates, or pushes/styles out of contract — the observed failure modes.

### Collecting a dispatch — an agent without a report is not done

Dispatched agents routinely **finish the work but stop before emitting their final report** (measured: 2 of 11 authoring agents in one run, 6 of 12 auditors in another). Nothing errors; only the report is missing. A conductor that reads "the agent ran" as "the screen is built" then gates, styles and reports on work it never received.

Per dispatch, before advancing the screen past Step 4a:

1. Confirm a returned report that **matches the Contract A return list** (module + name + id, version-profile facts, resolved modelType, pushed/published state, structural-integrity confirmation).
2. Missing or partial → **`SendMessage` to resume that agent** (context intact, one turn) — never re-dispatch, which discards the markup and pays twice.
3. A screen whose agent never reported is `blueprint: not built` in the Step 6 summary, not silently omitted.

Same discipline one level down inside `shesha-form-edit`: `references/orchestration.md`.

## Fan-out map (the parallel axis is the SCREEN)

| Stage | Mode | Why |
|---|---|---|
| 1 Ingest | serial, once | one design source → one token set + screen inventory |
| **2 Comprehend** | **∥ one agent per screen** | read-only, fully independent |
| 3 Theme | **BARRIER, once** | app theme set once before any screen is styled |
| **4a Structure author** | **∥ one agent per screen** | distinct forms; each returns markup only |
| 4a Push | serial / central | the one gated push path |
| 4b Style | central | `shesha-design-system` styles centrally for coherence |
| 5 Verify | **serial** | placement + visual are browser-bound (one Playwright session) |

Cross-link ordering (list → detail → create) governs the **push + verify** sequence, not the authoring. Within one screen's build, `shesha-form-edit` may fan out its own `form-author`s (its orchestration.md) — one level down; the conductor stays at the screen axis. Orchestrate with `superpowers:dispatching-parallel-agents`.

**Threshold:** 1 screen → inline, no dispatch. 2+ screens → MUST fan out Steps 2 + 4a, one agent per screen; a multi-screen build run serially is a defect.

**Sequencing rules:** theme first, once → comprehend before build → structure before style, per screen → gates in order (5a structural → 5a.5 placement → 5b visual; a form failing placement is routed back, never styled over) → one push path → one agent per screen is the target (more is waste, fewer for 2+ screens is a defect).
