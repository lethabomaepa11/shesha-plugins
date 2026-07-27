# Applying the app-level theme (set once per project)

The first of the two styling layers. Set the brand primary, base font and base radius (plus semantic + neutral colours) at the **application theme** so the whole portal inherits them — then per-component blocks only handle what the global theme can't express.

## Mechanism (Shesha)

The app theme is the `Shesha.ThemeSettings` setting (Ant Design `ConfigProvider` tokens). Set it via **Configuration Studio → Settings → Default UI → Frontend → Theme settings**, or via the settings API. It is **client-specific** — when writing via API, send the `sha-frontend-application: default-app` header and supply the value as an OBJECT (not a JSON string). Map the brand tokens onto AntD 6.x token names per [shesha-design-standards.md](shesha-design-standards.md) (colorPrimary/…/semantic/neutral/type/shape).

> Do NOT edit `ConfigProvider`/app-provider/layout or any Shesha frontend source for theming — theme only through the Configuration Studio / settings API. The shipped theme settings cover **colours + sidebar only**.

## Font: NOT settable at the app theme on 0.45

**Do not try to set a base font here on a 0.45-class backend.** `IConfigurableTheme.application` is Ant Design's **legacy colour-only `Theme`** (`primaryColor` / `errorColor` / `successColor` / `warningColor` / `infoColor` + layout/sidebar colours). There is **no `fontFamily` token and no font field in the editor**. Writing one is silently ignored — no error, no font.

Consequences you must plan around, and report honestly:

- The bare `<body>` has no font rule, so the whole portal falls back to the browser serif default — measured as **Times New Roman** portal-wide. This affects every form and block, not just yours.
- **Authored `text` components DO render their own `font.type`** (measured: computed `font-family: Figtree`, 24px/800). So headings and labels you author are fine; serif leaks only into elements you left un-fonted.
- Therefore: **font every text component you author.** There is no global fallback to inherit.
- The available families are a fixed enumeration, not a free CSS stack — see [typography-limits.md](typography-limits.md) before choosing a value.

When a brand names a font, report it as *"font applied per-component; portal body font is not settable on 0.45"* — never as "brand font applied".

## When the settings write is refused

`Settings/UpdateValue` against `Shesha.ThemeSettings` is a plausible target for a harness permission classifier to block (measured: refused twice in one run, via both an inline shell command and a workdir node script). It is **not** something to work around by editing frontend source.

If the write is refused or otherwise fails, do all three:

1. Emit a manual instruction block naming the exact path (**Configuration Studio → Settings → Default UI → Frontend → Theme settings**) and the exact token values, so the user can apply it in one pass.
2. Record the app theme as **NOT set** in the run report.
3. Name what stays default AntD blue as a result (below). Never claim a brand match with the app theme unset.

## What stays default blue until the app theme is set

Per-component v7 blocks cannot reach these — they are `ConfigProvider` territory, and this is the list that makes an otherwise well-styled form still read as "not our brand":

primary buttons · links · focus rings · validation outlines · tab ink-bars · select / date-picker internals (dropdown active row, calendar today/selected) · checkbox and radio checked states · switch on-state · slider track and handle.

## When to apply vs skip

- **Apply** when establishing a brand, or when the complaint is "buttons/links/active states are the wrong colour" (that's the app theme, not per-component blocks).
- **Skip** only for a one-off single-form tweak where the app theme is already correct.

## Verify

Check in the running app: a primary button, a link, an active tab ink-bar and a focus ring should all be the brand primary; the page background should be the brand canvas; base radius on inputs should match. Clear the IndexedDB cache (`/favicon.ico`) after changing theme settings so the frontend re-reads them.
