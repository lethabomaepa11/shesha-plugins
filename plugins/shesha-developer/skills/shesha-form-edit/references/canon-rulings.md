# Canon rulings — settled questions auditors must not re-litigate

Every ruling here exists because two competent reviewers reached **opposite verdicts on the same markup**, and the disagreement cost a run. The canon was ambiguous, not the markup.

**How to use this file:**

- **Authors** follow the "author this" column for new work.
- **Auditors** must cite a ruling id to fail anything covered here. A `fail` verdict on a pattern this file marks *tolerated* is itself the defect — re-audits and mass re-stamps are far more expensive than the deviation.
- Every ruling separates **what to author** from **what renders**. Those are different questions, and conflating them is what produced the flip-flops.

---

## R1 — Card slot `parentId`: author `content.id`, tolerate the card's id

**The conflict.** A card exposes `header` and `content` as `customContainerNames` slots (see `assets/components-kb/card.json`) — the KB describes them as slots, "not addressable components". So which id do a card's children take as `parentId`: the card's, or the content slot's? One run's auditors ruled the card's id **correct**, citing the KB. A later run's auditor ruled the identical pattern a **fail**, citing the golden corpus. Neither cited a ruling, because there wasn't one.

**Ruling.**

| | Verdict | Evidence |
|---|---|---|
| **Author** `parentId = content.id` | **Standard for all new work** | Unanimous in the golden corpus — **28 of 28 cards across all 7 golden production forms**, zero exceptions. The golden forms are real designer-round-tripped production markup, so this is what the Shesha designer itself emits. |
| **Card's own id** | **Tolerated — renders correctly** | Browser-verified across two independent runs: forms parenting card children to the card id render and interact flawlessly. The runtime renders from the nested tree and accepts either. |

**Therefore:**

- New markup uses `content.id`. It is the production convention and the designer-native shape.
- Existing markup using the card id is **not broken and must not be mass-re-stamped**. A run that declined to re-stamp 119 files on this basis made the correct call.
- An auditor may report card-id parenting at **`quality` severity** as a convention deviation. It must **never** be a `fail` or a render-defect finding. The direction of that earlier `fail` was right; its severity was wrong, and the severity is what triggered the near-miss re-stamp.

**Open risk (unverified — do not present as safe).** The **designer round-trip** of card-id parenting has never been tested. Opening such a form in the Shesha designer and saving it may re-nest or drop the children, since the slots are not addressable components. This is the substantive reason to author `content.id`, beyond convention: `content.id` is the only shape proven to survive both the runtime *and* the designer.

---

## R2 — Coloured header bands are opt-in brand chrome, never a default

**The conflict.** `assets/blocks/page-header-band.block.json` is a genuinely coloured band (`solidBackground: true` plus a `container:background.color` token slot), while the canonical layout patterns give list pages an **in-canvas heading** and detail pages a **hairline surface strip** — no colour. A block library that ships a banner block reads as an endorsement of it, so builds picked it up as the page-header default.

**Ruling.** The defaults come from the canon; the block is available when a design asks for it.

| Screen | Default page header |
|---|---|
| List / table page | In-canvas `h1` on the page canvas, no band (`shesha-design-system/references/default-layout-patterns.md`) |
| Detail page | Surface record bar with a 1px hairline bottom, no fill |
| Any screen, **only** when the design or brand explicitly calls for a coloured band | `page-header-band.block.json` |

The block is **kept, not deprecated** — a banded, formal treatment is a legitimate and sometimes required look (a public-sector build used deep-green bands deliberately, and that direction was the preferred one). What is not legitimate is reaching for it because it was in the blocks folder.

**Therefore:** absent an explicit instruction, a coloured page header is a **`quality` finding**, not a fail — the fix is to swap in the canon default. Using the block *with* an explicit design instruction is correct and must not be flagged at all. See [block-library.md](block-library.md).

---

## Adding a ruling

Add one only when a real disagreement has occurred — not to pre-empt hypothetical ones. Each ruling needs: the conflict as both sides argued it, the author-this verdict with its evidence, the tolerated-at-runtime verdict with its evidence, the resulting audit severity, and any open risk stated as unverified. A ruling that cannot cite evidence on both sides isn't a ruling, it's a preference.
