# Shesha Patterns App — Design

**Date:** 2026-07-26
**Status:** Approved design, not yet planned
**Affects:** `shesha-claude-designer`, `shesha-design-comprehension`, `shesha-design-system`, `shesha-form-edit`, plus one new Shesha app and one new skill

---

## 1. Context

`shesha-claude-designer` conducts design → Shesha app. It measures a design source into a blueprint, delegates structure to `shesha-form-edit` and styling to `shesha-design-system`, then verifies by re-measurement. It works, but its corpus of known-good markup is small and static:

- `shesha-form-edit/assets/golden/` — 8 production forms
- `shesha-form-edit/assets/blocks/` — 10 blocks (+ 9 paired style blocks in `shesha-design-system/assets/block-styles/`)
- `shesha-form-edit/assets/patterns/` — 2
- `shesha-form-edit/assets/examples/` — 13 seeds

Three problems follow:

1. **The corpus doesn't compound.** Every real form built across every Boxfusion project is thrown away as a reusable asset. The library only grows when someone hand-authors an addition.
2. **Bundled JSON rots silently.** A golden form is a file nobody executes. Across `0.45 → 0.46` it can stop rendering and nothing surfaces that until a build fails at a project.
3. **The component KB is generated from the wrong release.** `assets/components-kb/_meta.json` records `sourceBranch: releases/0.43`, while `shesha-design-system` styles against the 0.45 model (`desktop`/`tablet`/`mobile` v7 blocks) and explicitly documents that those blocks are inert on 0.43-class backends. This gap exists today, independent of this work.

**Intended outcome:** a deployed Shesha app holding a living, queryable, self-validating corpus of form patterns that grows from real project work — retrieved by the skills *after* design decisions are made, to ground them in markup that provably renders.

### Relationship to `ui-ux-pro-max-skill`

The comparison that prompted this. That project is a **taste engine**: flat CSVs (192 product types, 84 styles, 192 palettes, 74 font pairings, 161 reasoning rules) plus a stdlib BM25 script that recommends a design system, then hands off to generic code generation. It uses no database.

This design is deliberately **not** that. Our skills solve fidelity and execution, not taste — the design already exists by the time patterns are queried. What we borrow is the *shape*: queryable data + a scored router, rather than prose in Markdown. What we add is the thing they cannot have — output validated against a real renderer.

A taste layer for the no-design path remains a **non-goal** here (§13).

---

## 2. Decisions

| # | Decision | Rationale |
|---|---|---|
| 1 | Patterns live in a **deployed Shesha app**, not a repo | Patterns are `FormConfiguration`s — they render or they visibly don't. Continuous validation against the live renderer. |
| 2 | Corpus is **both curated and mined** | Curated alone is authoring-bottlenecked; mined alone has no quality floor. |
| 3 | **Retrieval unit splits by provenance** — mined returns whole screens, curated returns blocks | Mining natively yields whole forms; decomposing them into clean seams is hard and manual. Humans author blocks. |
| 4 | Search = **facet filter + fingerprint rank** | Facets always work. Fingerprint ranking applies when a blueprint exists, and degrades gracefully when it doesn't. |
| 5 | Ingest = **batch bootstrap + verified auto-candidate + interactive nomination** | Bootstrap for volume, auto-candidate for passive growth, nomination for quality and human metadata. |
| 6 | **Single internal instance + local cache**, bundled assets as floor | One thing to deploy. Retrieval must never block a build. |
| 7 | Nominated patterns go **live immediately**, no review queue | No maintainer bottleneck. Mitigated by inverted scrub default, traceability + takedown, and hard-fail gates. |

All projects are Boxfusion-internal engagements. Cross-project sharing is internal governance, not inter-company data sharing.

---

## 3. Architecture

Three tiers, degrading. Retrieval **never blocks a build**.

```
  REMOTE    Boxfusion patterns app (a Shesha app)      authoritative, compounds
              curated blocks + nominated/mined screens
                        |  5s budget, then fall through
  CACHE     .claude/cache/shesha-patterns/             survives restricted egress
                        |
  BUNDLED   assets/{golden,blocks,examples,patterns}   always works, never removed
            assets/components-kb/<generation>/
```

Worst case — app down, no network, no credentials — is today's behaviour. The bundled floor is what already ships and is never removed.

---

## 4. The patterns app

A Shesha app, built with the existing `domain-model` and `shesha-app-layer` skills. Not a bespoke service.

The pattern's markup **is a real `FormConfiguration`**. Curated blocks get the same treatment — each block is stored as a form config containing just that block — so blocks are provably valid too. Blocks carry a paired style half, mirroring today's `blocks/*.block.json` + `block-styles/*.style.json` split.

### `Pattern` entity

```
Pattern
  formConfigurationId   link  → the real, rendering form config
  name                  string
  slug                  string  unique
  useWhen               string  required — human-authored
  dontUseWhen           string  required — human-authored (the anti-pattern note)
  archetype             reflist PatternArchetype
  provenance            reflist PatternProvenance
  sheshaGeneration      reflist SheshaGeneration
  unit                  reflist PatternUnit          screen | block
  fingerprint           string  hash of normalised type tree   → dedup
  fingerprintTree       json    the tree itself                → similarity rank
  entityShape           tags    has-child-tables, has-tabs, has-rail, col-band
  industry              tags
  usageCount            int     tiebreak + promotion signal
  gateResults           json    guardrails + styledness at ingest
  sourceProject         string  traceability
  nominatedBy           string  traceability
  isRetracted           bool    takedown without deletion
```

`useWhen` / `dontUseWhen` are the fields that make this more than a JSON dump. They are the closest analogue to `ui-ux-pro-max`'s reasoning rules, and they can only come from a human — which is what the nomination dialogue exists to capture.

### Reference lists

```
PatternArchetype    table-worklist | detail-view | add-form | modal-dialog
                    stat-cards | report-screen | dashboard | auth
PatternProvenance   curated | nominated | promoted | mined
SheshaGeneration    0.43 | 0.45 | 0.46
PatternUnit         screen | block
```

### `PatternSearchAppService`

One endpoint. Facet filter → candidate set → rank. Ranking is fingerprint tree similarity when a `fingerprintTree` is supplied, otherwise `provenance` order then `usageCount`.

---

## 5. Fingerprint — one implementation, not two

Dedup (ingest) and similarity ranking (query) use the same artifact: the component tree normalised by stripping ids, labels, bindings, and `propertyName`s, keeping types and nesting.

**The skill computes fingerprints in JS and submits them; the app only stores and compares.** If the app recomputed them in C#, the two implementations would drift and matching would silently degrade — with no error surfaced, which is the worst failure mode available.

Build it off the existing tree walker at `shesha-form-edit/scripts/lookup.js:22` (`collectTypes`), which already does the traversal.

Two outputs:
- `fingerprint` — a hash, for equality/dedup
- `fingerprintTree` — the normalised tree, for similarity scoring

---

## 6. Scrubbing

**Primary justification is reusability, not privacy.** A pattern carrying `<Project>LoanApplication` and `applicantIdNumber` is not reusable regardless of who may see it. Genericness is the goal; traceability handles governance.

Evidence that this leaks without anyone intending it: a single project name currently appears in 7 hand-authored files across this repo — a theme `$source`, two SKILL/README bodies, migration docs in both plugin copies, and a hardcoded script comment. Nobody decided to put it there. Hence the inverted default below.

Structural, not textual — walk the tree and placeholder the *slots*:

```
replaced   modelType · propertyName · labels · endpoints
           formIds · reference-list identities · permissions
retained   component types · nesting · flex splits · widths
           tab structure · style blocks
```

`shesha-form-edit/scripts/slim-seed.js` and the `fleet-transformer` agent already contain most of this machinery.

**Inverted default:** nothing is retained unless explicitly opted back in. The failure mode becomes "chose to keep" rather than "forgot to remove."

---

## 7. Ingest

Three modes. All available on every project — they differ by purpose, not permission.

| Mode | Purpose | Trigger |
|---|---|---|
| Batch harvest | Bootstrap volume from existing projects | `/shesha-patterns harvest --backend <url>` |
| Auto-candidate | Passive growth | `shesha-form-edit` ledger reaches `verified`; opt-in per project to control noise |
| Nomination | Deliberate, high-quality entries with human metadata | `/shesha-patterns add <form> as "xyz"` |

`verified` is the key trigger for auto-candidate: a form that reached that state in `.claude/cache/shesha-form-edit/push-ledger.json` passed browser verification, so it demonstrably rendered. That is a quality signal a repo of JSON cannot produce.

### Common ingest pipeline

```
form config
   |  scrub          structural placeholdering, inverted default
   |  gate           validate-guardrails.js + validate-styledness.js
   |                 HARD FAIL — no --force, no overrides
   |  fingerprint    hash + normalised tree
   |  dedup          match against corpus
   |     |
   |     +-- hit  --> usageCount++ on existing, do not insert
   |     +-- miss --> insert
   v
Pattern
```

Gates are hard-fail because there is no review queue (§2, decision 7). Dedup hits incrementing `usageCount` is also the promotion signal — a fingerprint recurring across projects is by definition a house pattern, and `mined → promoted` can be driven off a threshold with no human involved.

---

## 8. Nomination flow

The high-quality path, and the only one that captures `useWhen` / `dontUseWhen`.

```
/shesha-patterns add <form-id | module/name> as "xyz"

1  ANALYSE                                          no questions asked
     fetch markup · detect backend generation
     run gates                        → fail: stop and report why
     compute fingerprint + tree
     derive entityShape tags, component inventory
     propose archetype from nearest fingerprint

2  ASK                                  only what cannot be inferred
     archetype        "looks like table-worklist — right?"   confirm
     use when         one line                               required
     don't use when   the anti-pattern note                  required
     industry         generic, or sector-specific?           tags
     dedup hit        "~92% identical to <existing>.
                       replace / add as variant / cancel"    conditional

3  SCRUB PREVIEW
     show the diff before anything leaves the project
       replaced:  <list>
       retained:  <list> — opt back in explicitly
     approve

4  SUBMIT      provenance = nominated · usageCount = 0
               sourceProject + nominatedBy recorded
```

Inferable facts are never asked. Only human knowledge is.

### Takedown

`/shesha-patterns remove <id>` sets `isRetracted`, removing it from search immediately without deleting history. With no review gate, retraction is what keeps the one-way door a door.

---

## 9. Retrieval

Invoked **after** design decisions are made. The app is a markup corpus, not a taste engine — it grounds an existing design in real markup, it does not choose the design.

```
blueprint (or bare archetype on the no-design path)
   |  fingerprint         if a blueprint exists
   |  facet filter        archetype · sheshaGeneration · entityShape · provenance
   |                      → candidate set
   |  rank                tree similarity, else provenance order + usageCount
   v
screens[]  mined/nominated/promoted — whole forms, clone and adapt
blocks[]   curated — fragments, compose into gaps
   |
   v
clone nearest screen → patch gaps with blocks → hand to shesha-form-edit
```

Provenance ranking order:

```
curated     hand-authored, no project origin, no scrub needed
nominated   real production form + human vouched + full metadata
promoted    mined, earned it via usageCount threshold
mined       bulk-harvested, unreviewed
```

`nominated` is the strongest tier in practice: it rendered in production *and* a human wrote down when not to use it.

### Integration points

- `shesha-form-edit` **Step 5.0** — extend the existing mandatory retrieval router (`scripts/lookup.js`) to consult the patterns app before falling back to bundled `golden/` → `blocks/` → `examples/`.
- `shesha-claude-designer` **Step 3** — after `shesha-design-comprehension` produces blueprints, fingerprint each and query for nearest screens before planning the build.

---

## 10. Version handling

Every pattern carries `sheshaGeneration`; search filters on the generation detected from the target backend.

`assets/components-kb/` moves to per-generation directories:

```
assets/components-kb/0.43/
assets/components-kb/0.45/
assets/components-kb/0.46/
```

`lookup.js` resolves against the detected target. `generate-component-kb.js` already takes a source dir argument and is documented as re-runnable against a 0.45 checkout, so this is a regeneration, not a rewrite.

**When 0.46 lands: regenerate the KB and re-gate the corpus. Never hand-migrate.** Patterns that stop passing gates surface as a report; patterns that stop rendering surface in the app itself.

---

## 11. Error handling

| Condition | Behaviour |
|---|---|
| App unreachable / no credentials | Fall through to cache, then bundled. Log once. **Never block a build.** |
| Query exceeds 5s budget | Abandon, fall through |
| Gate failure at ingest | Reject, report the failing rule. No override. |
| Dedup hit | `usageCount++` on existing; do not insert |
| Fingerprint mismatch on round-trip | Report; do not silently accept |
| Retracted pattern in cache | Cache carries a TTL; retraction propagates on refresh |

---

## 12. Phasing

| Phase | Scope | Standalone value |
|---|---|---|
| **1** | Fingerprint + scrubber libraries. Version-key `components-kb`, generate 0.45. | Closes the 0.43/0.45 gap. Pure local win, no app required. |
| **2** | Patterns app: entity, reflists, search service. Seed curated tier from existing `blocks/` + `golden/`. | A queryable corpus of what already exists. |
| **3** | Nomination skill (`/shesha-patterns add`) + takedown. | High-quality entries with metadata start accumulating. |
| **4** | Retrieval wired into `shesha-form-edit` Step 5.0 and `shesha-claude-designer` Step 3. | The skills actually use the corpus. |
| **5** | Batch harvest + auto-candidate on `verified` + `usageCount` promotion. | The flywheel turns without intervention. |

Phase 1 is worth shipping regardless of whether the app is ever built, and should be split out as its own piece of work.

Nomination (3) is deliberately sequenced before batch harvest (5): it produces the metadata-complete entries that make ranking meaningful, and it validates the scrub and gate pipeline on a handful of forms before it runs across hundreds.

---

## 13. Non-goals

- **A taste layer.** No product-type → style → palette reasoning engine. Retrieval happens *after* design decisions. If the no-design path needs more than the shipped `shesha` theme, that is separate work.
- **Vector / semantic search.** Facet + fingerprint covers the expected corpus size. Embeddings can be added later without redesigning anything.
- **Decomposing mined screens into blocks.** Seam-finding is hard and manual. Blocks stay hand-authored (decision 3).
- **Cross-generation pattern migration.** Regenerate and re-gate, don't migrate.
- **Replacing bundled assets.** They remain the offline floor permanently.

---

## 14. Verification

| Check | Method |
|---|---|
| Round-trip integrity | Harvest a known project → retrieve → rebuild → fingerprints must match |
| Fallback | Block network access; confirm builds complete off bundled assets with no error surfaced to the user |
| Gate | Feed deliberately broken markup to ingest; confirm hard rejection and a named failing rule |
| Scrub | Nominate a form with known project-specific identifiers; confirm none survive into the stored pattern |
| Dedup | Nominate two near-identical forms; confirm one `Pattern` row with `usageCount = 2` |
| Corpus health | Patterns that stop rendering after a Shesha upgrade are visible **in the app**, not discovered at a project |

The last row is the point of the whole design: the app is a continuous integration test for the pattern library.

---

## 15. Open risks

1. **Fingerprint similarity tuning.** Tree-similarity scoring needs a threshold nobody can pick correctly in advance. Expect to tune against a real corpus in Phase 4. Too loose returns noise; too tight returns nothing and the skill silently falls back to bundled assets.
2. **Corpus quality drift with no reviewer.** With everything live immediately (decision 7), the automated gates and inverted scrub default carry the full weight. If quality degrades, the cheapest correction is a periodic report grouped by `sourceProject` — spot-checkable without blocking anyone.
3. **Dedup at scale.** Mining 40 projects could yield hundreds of near-identical tables. If dedup under-matches, volume makes search *worse* than the 8 golden forms. This is the single biggest technical risk in Phase 5, and the argument for sequencing nomination first.
4. **The 0.43/0.45 KB gap is a prerequisite.** Version-keyed retrieval is meaningless while the shipped KB describes a different renderer generation than the one being styled.
