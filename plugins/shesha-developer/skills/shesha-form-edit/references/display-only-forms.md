# Display-only forms — the factory track

For screens that render a **design**, not an entity: template packs, pattern/block libraries, gallery indexes, branded mock screens, landing and confirmation pages. No entity, no CRUD, no metadata gate.

A display-only form is exactly this triple in `formSettings`:

```json
{ "modelType": null, "dataLoaderType": "none", "access": null }
```

## Why this track exists

Three consecutive real runs (a component gallery, a 35-block library, an 8-form template pack) took the entity-bound path — golden seed, entity gate, CRUD wiring — and abandoned it, hand-rolling factory scripts in scratchpad every time. That was the right call, not a discipline failure: cloning a 2,000-line entity-bound seed to build a display-only screen means deleting most of it, and the deleted parts leave residue. This track makes the fast path the supported one.

**Use it when** the screen has no entity behind it. **Don't use it when** the screen reads or writes data — that is the golden-archetype path ([examples.md](examples.md)), and the entity gate in [entity-binding.md](entity-binding.md) still applies.

## The pipeline

```
compose with factories.mjs → validate → push-form.mjs → browser-verify
```

Steps that **do not** apply: 4.5 entity introspection, the metadata-availability gate, the reference-list gate, `fullstack-prereq-checker`. Steps that **still** apply, without exception: Step 6 validation, Step 7 push, Step 8 re-fetch verify, Step 9 browser smoke. A display-only form is still a form — "no entity" never means "no gates".

Styling is **not** a separate pass here: the factories read a brand token file, so output is styled by construction and clears `validate-styledness.js` (~92% coverage measured). Step 6.5 is therefore already satisfied — do not also route these through a design-system quick pass.

## Composing — `scripts/factories.mjs`

```js
import { createFactories } from '<skill-root>/scripts/factories.mjs';
const F = await createFactories('<skill-root>/../shesha-design-system/assets/themes/shesha.tokens.json');

const markup = F.form(F.pageWrap('page', [
  F.pageTitle('title', 'Loan applications', 'All applications awaiting a decision'),
  F.row('kpis', [F.kpi('k1', 42, 'Open'), F.kpi('k2', 'R 4.2m', 'Pipeline')],
        { style: { display: 'flex', flexDirection: 'row', flexWrap: 'nowrap', justifyContent: 'space-between', gap: '16px' } }),
  F.bgroup('acts', [F.navItem('open', 'Open worklist', '/dynamic/<module>/loan-worklist')]),
  F.tableCard('tbl',
    [{ label: 'Reference', w: 18, mono: true, strong: true },
     { label: 'Applicant', w: 40 },
     { label: 'Amount',    w: 22, align: 'right', strong: true },
     { label: 'Status',    w: 20, type: 'status', align: 'right' }],
    [['LN-0142', 'Thabo Molefe', 'R 250 000', { label: 'Under review', tone: 'warning' }]]),
]));
```

`F.form()` stamps every `parentId` and attaches the display-only `formSettings`. Write the result to disk and push it — nothing else to assemble.

**Primitives:** `txt` `cont` `row` `col` `cell` `pill` `field` `fileUpload` `bgroup` `navItem` `messageItem` `eyebrow`
**Composites:** `pageWrap` `pageTitle` `card` `headerStrip` `tableCard` `kpi` `metaCell` `withBottomBorder`
**Plumbing:** `form` `stampTree` `displayOnlySettings` `brand` (resolved tokens)

### What the factories guarantee so you don't have to remember it

| Guarantee | The failure it prevents |
|---|---|
| Cells sized via `desktop.dimensions.width`, normalised to sum ≤ 100% | Flex sizing in the `style` string is **inert** (inner div) — header and body columns drift apart |
| `flexWrap: 'nowrap'` on every row | Widths summing to even 100.1% wrap the last column onto a second line |
| `pill()` is an `inline-flex`, `width: fit-content` wrapper at **radius 12** | A background on an oversized parent renders an offset "blob"; full-pill 9999 reads as a blob too |
| `nowrap` on every uppercase micro-label | Uppercase text breaks mid-word (`VERIFIE` / `D`) |
| `bgroup()` always sets `isInline: true` | Items collapse into a `…` overflow menu |
| `labelCol`/`wrapperCol` at `span: 24` | Top-labelled fields wrap even short labels like "First name" |
| `font.type` resolved to ONE enumeration family, platform aliases skipped | `-apple-system` leads the default stack and renders **nothing** off-platform → serif fallback |
| `txt()` splits `desktop.font` from `customStyle` code-mode, and emits **no** legacy `style` string | The legacy string wins over every channel, silently making the font block decorative |
| `fileUpload()` throws without `ownerType` + `ownerId` | Renders `ant-upload-disabled` and does nothing |
| Text ≥ 22px uses `textType:'title'` + `level: 3` | `level: 1` caps the size (~38px) regardless of `font.size` |

**Expected validator noise:** `validate-styledness.js` reports `inline-style-conflict` on *containers*. That is a false positive here and must not be "fixed" — a container's `desktop.*` block reaches the outer div while its style fn reaches the inner div, so both are required on 0.45 ([renderer-physics.md](renderer-physics.md)). Text nodes carry no `style` string, so any conflict reported on a `text` node **is** real.

## Pushing — `scripts/push-form.mjs`

```
node <skill-root>/scripts/push-form.mjs <markup.json> --module <mod> --name <form> \
     [--label "..."] [--base <url>] [--token <file>] [--dry-run]
```

Create-or-update-in-place: `GetByName` → reuse the id → `PUT UpdateMarkup`, so **the formId survives re-pushes**. That matters more here than anywhere else — a pattern library's whole contract is that a formId is a stable, copyable handle, and delete-then-create silently breaks every gallery row and saved link ([api.md §7.5](api.md)).

Before touching the network it fails on duplicate ids, missing `parentId`, non-integer `version`, and a broken stringify round-trip; afterwards it re-fetches and compares component counts. It **refuses** a versioned (0.43-class) backend — those need [version-lifecycle.md](version-lifecycle.md).

`--dry-run` runs every check and pushes nothing. Use it as the pre-push gate in a fleet loop.

## Inspecting — `scripts/inspect-form.mjs`

```
node <skill-root>/scripts/inspect-form.mjs <markup.json> [--styles] [--depth N]
node <skill-root>/scripts/inspect-form.mjs --module <mod> --name <form> [--base <url>] [--token <file>]
```

Compact tree with per-node version/editMode/style channels, a type histogram, whether the form is display-only, and the defects worth knowing immediately (missing version, missing `parentId`, a non-inline buttonGroup). Reach for this instead of reading a markup file — reading one is a context trap.

## Cloning — `scripts/clone-form.mjs`

```
node <skill-root>/scripts/clone-form.mjs <seed.json> <out.json> [replacements.json]
```

Re-stamps every id (including `card.header`/`card.content` slot ids and `buttonGroup` item ids), rewrites `parentId` through the same map, applies ordered `[["find","replace"]]` pairs, and refuses to emit a clone still sharing ids with its seed. It warns when a replacement matches nothing — a silent no-match is how a half-relabelled clone ships.

**Cloning inherits defects.** Measured: cloned tables and chips reproduced their alignment and blob bugs across a whole set, and the polished screens had to be rebuilt from factories anyway. Clone for a fast first pass or from a known-good source; compose from factories when the result needs to be good.

## Fleet notes

A pattern library is a fleet, so [orchestration.md](orchestration.md) applies: one `fleet-transformer` for a bulk mutation (never one agent per form), auditor fan-out past ~3 forms, a `form-manifest.json` entry per form, push from an **explicit allowlist** — agents write stray evidence files into the output directory. Gallery/index forms that list other forms must be updated in place so their own formId survives.
