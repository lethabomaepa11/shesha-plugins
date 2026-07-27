# Component registration — KB presence is not proof a component renders

The component KB is **source-derived**: a component has a `components-kb/<type>.json` because the type exists in the Shesha source, not because the frontend you are targeting can render it. Registration is a property of the **adminportal build**, and a component the build doesn't register fails in the most expensive way — the markup validates, the push succeeds, every gate passes green, and the form renders a text stub where the component should be.

## Symptom

The rendered form shows the literal string:

```
Component 'chart' not registered
```

with no matching component in the DOM (measured: 0 `<canvas>` elements for `chart`) and **no console error that names a fix**. It looks like a markup defect and is not one.

## Known-unregistered on the measured 0.45 adminportal build

| Type | KB says | Reality | Use instead |
|---|---|---|---|
| `chart` | v-stamped, full prop set | **NOT registered** | stat tiles (`statistic`) + `progress` + `datatable` |
| `imageAnnotation` | v3, full prop set | **NOT registered** | `fileUpload`, or `image` for display |

Both have complete KB entries. Neither renders. A charts-family roadmap was dropped on this discovery.

**This list is build-specific, not a Shesha 0.45 property.** Another 0.45 adminportal may register both. Treat it as a prior, not a rule — and re-check rather than assume when the target frontend changes.

## The check — before designing a screen around an exotic component

For anything outside the everyday set (inputs, container/card/tabs, datatable/datalist, buttonGroup, text, dividers, status components): **push one instance and look at it** before building a screen that depends on it. One throwaway form is minutes; discovering it after authoring a dashboard around it is a rebuild.

This is the cheapest gate in the skill and it applies before styling, before CRUD wiring, before fan-out.

## Registered but crippled without configuration

Distinct failure mode — the component *is* registered, renders, and is still unusable until a required prop is supplied:

- **`fileUpload` (v5)** renders with the `ant-upload-disabled` class and does nothing when it has no owner. Give it `ownerType` (e.g. `"Shesha.Domain.Person"`) **and a real `ownerId`** and it becomes live (both the button and the dragger). No backend change is needed — files attach through the standard StoredFile infrastructure. A bound `fileUpload` also fires two harmless `400`s on its list-files-for-owner fetch; the control still works.
- **`statusTag`** renders as null when `mappings` is absent from the *stored* markup. Designer `initModel` defaults do not persist — always write `mappings` explicitly.
- **`datalist`** renders blank with inline items on 0.45; it needs a `formId` row-template form, so a datalist costs two forms.

## Related

A **stale or absent component `version`** silently drops the whole style block, and a version above the migrator's max makes the component inert — a different silent failure with the same signature. See [renderer-physics.md](renderer-physics.md).
