# Typography limits — what Shesha can actually render

Read before choosing any font value, and before promising a brand's typeface. Measured on a **0.45.x** backend + adminportal. The two mistakes this file prevents both fail *silently*: a font that never loads, and a font stack that renders once but won't survive the designer.

## Contents

- [The three rules](#the-three-rules)
- [The fixed family enumeration](#the-fixed-family-enumeration)
- [`font.type` vs `$antdTheme.fontFamily`](#fonttype-vs-antdthemefontfamily)
- [letter-spacing, text-transform, line-height](#letter-spacing-text-transform-line-height)
- [Shipped theme audit](#shipped-theme-audit)

## The three rules

1. **No web fonts load in Shesha forms.** No `@font-face`, no Google Fonts, no CDN. A brand font that isn't already on the user's machine will not render — it silently falls through to the next family in the stack.
2. **There is no app-level font on 0.45.** The theme model has no font token, so the portal `<body>` falls back to the browser serif default (measured: **Times New Roman**). See [app-theme.md](app-theme.md). Consequence: **font every `text` component you author** — there is no global sans to inherit.
3. **`font.type` takes ONE family from the enumeration below**, not a CSS stack.

## The fixed family enumeration

The designer's `font.type` dropdown is a closed list (source: the `@shesha-io/reactjs` dist bundle):

`Arial` · `Helvetica` · `Times New Roman` · `Courier New` · `Verdana` · `Georgia` · `Segoe UI` · `Palatino` · `monospace` · `Garamond` · `Comic Sans MS` · `Trebuchet MS` · `Arial Black` · `Impact` · `-apple-system` · `BlinkMacSystemFont` · `SF Mono`

- **Serifs available:** `Times New Roman`, `Georgia`, `Palatino`, `Garamond`. That is the entire set — no Didot, Bodoni, Playfair, or any other display serif.
- **Sans for a Windows estate:** `Segoe UI` is the safest single value.
- The renderer assigns `t.fontFamily = font.type` directly, so a raw CSS stack *does* render. But it is not an enumeration member, so it **will not round-trip in the designer dropdown** — someone opening the form in the designer sees an empty font field and can silently reset it. Author a single family.

## `font.type` vs `$antdTheme.fontFamily`

Two different fields with two different rules — and on 0.45 only one of them does anything:

| Field | Accepts | Status on 0.45 |
|---|---|---|
| per-component v7 `desktop.font.type` | ONE enumeration family | **works** — measured `font-family: Figtree` at 24px/800 on an authored heading |
| theme token `$antdTheme.fontFamily` | a CSS stack | **inert** — the 0.45 theme model has no font token, so nothing consumes it |

Keep `$antdTheme.fontFamily` in token files for forward-compatibility, but never count on it for a 0.45 result, and never report it as "the app font is set".

## letter-spacing, text-transform, line-height

The v7 `font` block is `{color, type, align, size, weight}` — it cannot express these. The channel that can is **`text.customStyle` in code-mode**:

```json
"customStyle": { "_mode": "code", "_code": "return { letterSpacing: '0.04em', textTransform: 'uppercase' };" }
```

Proven on the live status chip and KIB micro-labels — see [capability-matrix.md](capability-matrix.md).

Do **not** reach for the legacy `style` JS-string to get these: it wins over every other channel, so using it for one property silently discards the whole v7 block. And do not rely on `stylingBox` — it carries margin/padding keys only ([styling-mechanics.md](styling-mechanics.md)).

Two companions the canon depends on:

- Uppercase micro-labels: either `textTransform` via `customStyle`, or write the literal uppercased string.
- Any uppercase or pill label needs `whiteSpace: 'nowrap'` — uppercase text wraps mid-word at narrow widths (measured: a status pill rendering as `VERIFIE` / `D`).

## Shipped theme audit

Checked against the enumeration:

| Theme | `type.family` | Verdict |
|---|---|---|
| `the-wardrobe` | `Georgia` body / `Garamond` display | **Compliant.** Single enumeration families, and its `$fontConstraint` documents the limit. Use it as the model for new brand files. |
| `wcg` | `"Segoe UI", …` stack | Leads with an enumeration family, and its `$fontPolicy` already records "prototype used Inter — do not load web fonts". For `font.type` use the bare `Segoe UI`. |
| `shesha` (default) | `-apple-system, BlinkMacSystemFont, "Segoe UI", …` stack | Every member is in the enumeration but the **stack is not**. For `font.type` use a single family (`Segoe UI`); keep the stack only in `$antdTheme`. |
| `requirements-studio` | `"Inter", -apple-system, …` stack | **Inter never renders** — it is a web font and Shesha loads none. Text falls through to `-apple-system`/`Segoe UI`. Do not describe output as "Inter"; either accept the fallback or restate the brand against the enumeration. |

When authoring a new brand file, copy `the-wardrobe`'s pattern: resolve the brand's intent to the closest enumeration family, and record the substitution in a `$fontConstraint` note so the next run doesn't re-litigate it.
