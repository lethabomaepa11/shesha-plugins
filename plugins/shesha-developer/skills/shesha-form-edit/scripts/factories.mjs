// Display-only form factories — correct-by-construction Shesha 0.45 markup.
//
// Every primitive here encodes a fact that cost a live run to learn: cells sized via
// desktop.dimensions.width (the ONLY channel reaching a container's outer div), nowrap on
// every flex row and uppercase label, status pills as inline-flex fit-content wrappers at
// radius 12, buttonGroups with isInline:true, top labels at span 24, and font.type resolved
// to a single family from Shesha's fixed enumeration.
//
// Brand values are READ from a shesha-design-system theme token file — never inlined here.
// Usage:
//   import { createFactories } from '<skill-root>/scripts/factories.mjs';
//   const F = await createFactories('<skill-root>/../shesha-design-system/assets/themes/shesha.tokens.json');
//   const markup = F.form(F.pageWrap('page', [ F.pageTitle('t','Applications','All loan applications') ]));
//
// Scope: display-only screens (modelType:null, dataLoaderType:'none'). For entity-bound CRUD
// forms clone a golden archetype instead — see references/examples.md.

import fs from 'fs';
import crypto from 'crypto';

const uid = () => crypto.randomUUID();

// Shesha's font.type dropdown is a CLOSED list (references in shesha-design-system/
// references/typography-limits.md). A CSS stack renders but will not round-trip in the
// designer, so we resolve to a single member and refuse anything else.
export const FONT_FAMILIES = [
  'Arial', 'Helvetica', 'Times New Roman', 'Courier New', 'Verdana', 'Georgia', 'Segoe UI',
  'Palatino', 'monospace', 'Garamond', 'Comic Sans MS', 'Trebuchet MS', 'Arial Black',
  'Impact', '-apple-system', 'BlinkMacSystemFont', 'SF Mono',
];

// Platform-specific aliases. They ARE enumeration members, but `font.type` is a single
// concrete family — not a stack with fallbacks — so picking one of these on the wrong OS
// resolves to nothing and the text drops to the browser serif default. Only use one if the
// stack offers no real family.
const SYSTEM_ALIASES = new Set(['-apple-system', 'blinkmacsystemfont']);

/**
 * Resolve a CSS font stack (or single family) to one enumeration member.
 * Prefers a concrete, widely-installed family over a platform alias — for the default
 * `shesha` stack that means "Segoe UI", not the leading "-apple-system".
 */
export function resolveFontFamily(stack, fallback = 'Segoe UI') {
  if (!stack) return fallback;
  const members = String(stack).split(',')
    .map((raw) => raw.trim().replace(/^["']|["']$/g, ''))
    .map((name) => FONT_FAMILIES.find((f) => f.toLowerCase() === name.toLowerCase()))
    .filter(Boolean);
  const concrete = members.find((f) => !SYSTEM_ALIASES.has(f.toLowerCase()));
  if (concrete) return concrete;
  if (members.length) {
    console.warn(`[factories] font stack "${String(stack).slice(0, 60)}" offers only platform aliases (${members.join(', ')}) — font.type is a single family, so this renders nothing off-platform. Using "${fallback}".`);
    return fallback;
  }
  // Nothing in the stack is renderable+round-trippable. Say so loudly rather than
  // emitting a value the designer will blank out (e.g. a web font like Inter).
  console.warn(`[factories] font stack "${String(stack).slice(0, 60)}" has no member of Shesha's family enumeration — falling back to "${fallback}". See typography-limits.md.`);
  return fallback;
}

/** Load a brand token file and flatten it to the values the primitives need. */
export function loadBrand(tokensPath) {
  const t = JSON.parse(fs.readFileSync(tokensPath, 'utf8').replace(/^﻿/, ''));
  const p = t.palette || {};
  const s = p.surfaces || {}, l = p.lines || {}, k = p.ink || {}, b = p.brand || {};
  return {
    $tokensPath: tokensPath,
    T: {
      canvas: s.canvas, surface: s.surface, surfaceAlt: s.surfaceAlt, inset: s.surfaceInset,
      hairline: l.border, strong: l.borderStrong, divider: l.divider,
      ink: k.primary, inkMuted: k.muted, inkSoft: k.soft, inkFaint: k.faint,
      primary: b.primary, tint: b.tint, tintSoft: b.tintSoft,
    },
    BADGE: t.statusLifecycle?.badges || {},
    radius: t.radius || { sm: 4, md: 6, lg: 8, pill: 9999 },
    // Single-family values for font.type; the raw stacks stay for the legacy style channel.
    fontType: resolveFontFamily(t.type?.family),
    fontTypeMono: resolveFontFamily(t.type?.familyMono, 'monospace'),
    sansStack: t.type?.family,
    monoStack: t.type?.familyMono,
  };
}

export async function createFactories(tokensPath) {
  return makeFactories(loadBrand(tokensPath));
}

export function makeFactories(brand) {
  const { T, BADGE, radius } = brand;
  const badgeTone = (tone) => BADGE[tone] || BADGE.draft || { bg: T.inset, fg: T.inkMuted, border: T.strong };

  /**
   * text. Two channels, deliberately NOT overlapping:
   *   - desktop.font carries {size,weight,color,type,align} — the font channel.
   *   - customStyle (code-mode) carries ONLY what the font block cannot express:
   *     text-transform, letter-spacing, line-height, margin, white-space, ellipsis.
   * No legacy `style` JS-string: it wins over every other channel, so using it here would
   * silently make desktop.font decorative (5-channel precedence, styling-mechanics.md).
   * textType is chosen by size because title+level CAPS the rendered size (~38px at level 1).
   */
  function txt(pn, content, o = {}) {
    const {
      size = 14, weight = 400, color = T.ink, mono = false, upper = false,
      ls, align = 'left', mb, ellipsis = false, nowrap = false, lineHeight,
    } = o;
    const css = {};
    if (upper) css.textTransform = 'uppercase';
    if (ls != null) css.letterSpacing = ls;
    if (mb != null) css.marginBottom = mb + 'px';
    if (lineHeight != null) css.lineHeight = String(lineHeight);
    if (ellipsis) { css.whiteSpace = 'nowrap'; css.overflow = 'hidden'; css.textOverflow = 'ellipsis'; }
    else if (nowrap) css.whiteSpace = 'nowrap';

    const font = { size, weight: String(weight), color, type: mono ? brand.fontTypeMono : brand.fontType, align };
    const isTitle = size >= 22;
    const node = {
      id: uid(), type: 'text', version: 2, propertyName: pn, componentName: pn,
      contentDisplay: 'content', content, contentType: 'custom',
      textType: isTitle ? 'title' : 'span', dataType: 'string',
      textAlign: align, color, fontSize: size,
      desktop: { font }, tablet: { font }, mobile: { font },
      ...(isTitle ? { level: 3 } : {}),
    };
    if (Object.keys(css).length) {
      node.customStyle = { _mode: 'code', _code: `return ${JSON.stringify(css)};` };
    }
    return node;
  }

  /**
   * container. Channels target DIFFERENT dom nodes, so both are required and this is not a
   * conflict: desktop.dimensions/background/border/stylingBox reach the OUTER div (the flex
   * item); the style fn reaches the INNER div and is the only way to set layout on 0.45.
   * deco.bg wins over a backgroundColor in styleObj — one channel per property.
   */
  function cont(pn, styleObj, kids, deco = {}) {
    if (deco.bg && styleObj && styleObj.backgroundColor) { styleObj = { ...styleObj }; delete styleObj.backgroundColor; }
    const c = {
      id: uid(), type: 'container', version: 6, propertyName: pn, componentName: pn,
      direction: styleObj.flexDirection === 'row' ? 'horizontal' : 'vertical',
      flexDirection: styleObj.flexDirection || 'column', display: 'flex', isDynamic: false,
      desktop: {}, tablet: {}, mobile: {}, components: kids || [],
    };
    if (deco.widthPct) c.desktop.dimensions = { width: deco.widthPct };
    if (deco.minHeight) c.desktop.dimensions = { ...(c.desktop.dimensions || {}), minHeight: deco.minHeight };
    if (deco.bg) c.desktop.background = { type: 'color', color: deco.bg };
    if (deco.hairline) {
      c.desktop.border = {
        border: { all: { width: '1px', style: 'solid', color: deco.hairlineColor || T.hairline } },
        radius: { all: deco.radius != null ? deco.radius : radius.lg },
        borderType: 'all', radiusType: 'all',
      };
    }
    const box = {};
    if (deco.pad != null) box.paddingTop = box.paddingBottom = box.paddingLeft = box.paddingRight = deco.pad + 'px';
    if (deco.py != null) { box.paddingTop = deco.py + 'px'; box.paddingBottom = deco.py + 'px'; }
    if (deco.px != null) { box.paddingLeft = deco.px + 'px'; box.paddingRight = deco.px + 'px'; }
    if (Object.keys(box).length) c.desktop.stylingBox = JSON.stringify(box);
    c.style = `return ${JSON.stringify(styleObj)};`;
    return c;
  }

  /** flex row — ALWAYS nowrap: widths summing over 100% wrap the last cell to a new line. */
  const row = (pn, kids, extra = {}) => cont(
    pn, Object.assign({ display: 'flex', flexDirection: 'row', flexWrap: 'nowrap', alignItems: 'center' }, extra.style),
    kids, extra.deco || {},
  );
  const col = (pn, kids, extra = {}) => cont(
    pn, Object.assign({ display: 'flex', flexDirection: 'column' }, extra.style), kids, extra.deco || {},
  );

  /** bottom-bordered variant (table headers, record bars, action bars). */
  function withBottomBorder(node, color) {
    node.desktop.border = { border: { bottom: { width: '1px', style: 'solid', color: color || T.divider } }, borderType: 'custom' };
    return node;
  }

  /**
   * status pill — rounded-rect radius 12, NOT a full pill (9999 reads as a blob), uppercase
   * 10.5/600. The background MUST sit on a fit-content inline-flex wrapper: putting it on an
   * oversized parent produces an offset blob beside the text.
   */
  function pill(pn, label, tone) {
    const t = badgeTone(tone);
    return {
      id: uid(), type: 'container', version: 6, propertyName: pn, componentName: pn,
      direction: 'horizontal', flexDirection: 'row', display: 'flex', isDynamic: false,
      desktop: {}, tablet: {}, mobile: {},
      style: `return ${JSON.stringify({
        display: 'inline-flex', alignItems: 'center', width: 'fit-content',
        padding: '4px 10px', borderRadius: '12px', backgroundColor: t.bg,
        border: `1px solid ${t.border || t.bd}`, whiteSpace: 'nowrap',
      })};`,
      components: [txt(pn + 'T', label, { size: 10.5, weight: 600, color: t.fg, upper: true, ls: '0.04em', nowrap: true })],
    };
  }

  /** table/grid cell — width via dimensions.width (%). Percentage flex in the style fn is INERT. */
  function cell(pn, widthPct, child, align = 'flex-start') {
    return {
      id: uid(), type: 'container', version: 6, propertyName: pn, componentName: pn,
      direction: 'horizontal', flexDirection: 'row', display: 'flex', isDynamic: false,
      desktop: { dimensions: { width: widthPct } }, tablet: {}, mobile: {},
      style: `return ${JSON.stringify({ display: 'flex', alignItems: 'center', justifyContent: align, minWidth: '0px', overflow: 'hidden' })};`,
      components: [child],
    };
  }

  const field = (pn, label, placeholder, widthPct) => ({
    id: uid(), type: 'textField', version: 5, propertyName: pn, componentName: pn,
    label, hideLabel: false, editMode: 'editable', placeholder,
    desktop: { dimensions: { width: widthPct || '100%' } }, tablet: {}, mobile: {},
  });

  /** fileUpload renders DISABLED without an owner — both ownerType and a real ownerId are required. */
  function fileUpload(pn, label, { ownerType, ownerId, dragger = false } = {}) {
    if (!ownerType || !ownerId) {
      throw new Error(`[factories] fileUpload("${pn}") needs ownerType AND a real ownerId — without an owner it renders ant-upload-disabled and does nothing. See references/component-registration.md.`);
    }
    return {
      id: uid(), type: 'fileUpload', version: 5, propertyName: pn, componentName: pn,
      label, hideLabel: false, allowUpload: true, allowReplace: true, allowDelete: true,
      isDragger: !!dragger, editMode: 'editable', ownerId, ownerType,
      desktop: {}, tablet: {}, mobile: {},
    };
  }

  const messageItem = (name, label, buttonType, message) => ({
    id: uid(), itemType: 'item', itemSubType: 'button', sortOrder: 0, name, label,
    buttonType, editMode: 'editable',
    actionConfiguration: { _type: 'action-config', actionName: 'Show Message', actionOwner: 'shesha.common', actionArguments: { message, type: 'success' }, handleSuccess: false, handleFail: false },
  });

  const navItem = (name, label, url, buttonType = 'primary') => ({
    id: uid(), itemType: 'item', itemSubType: 'button', sortOrder: 0, name, label,
    buttonType, editMode: 'editable', icon: 'ArrowRightOutlined', buttonAction: 'navigate',
    actionConfiguration: { _type: 'action-config', actionName: 'Navigate', actionOwner: 'shesha.common', actionArguments: { navigationType: 'url', url }, handleSuccess: false, handleFail: false },
  });

  /** buttonGroup — isInline:true is mandatory, else items collapse into a "…" overflow menu. */
  const bgroup = (pn, items) => ({
    id: uid(), type: 'buttonGroup', version: 10, propertyName: pn, componentName: pn,
    hideLabel: true, isDynamic: false, isInline: true, spaceSize: 'middle',
    desktop: {}, tablet: {}, mobile: {}, items,
  });

  const eyebrow = (pn, s) => txt(pn, s, { size: 11, weight: 700, color: T.inkSoft, upper: true, ls: '0.05em', mb: 4, nowrap: true });

  const headerStrip = (pn, title) => withBottomBorder(
    cont(pn, { display: 'flex', flexDirection: 'row', alignItems: 'center' },
      [txt(pn + 't', title, { size: 15, weight: 600, color: T.ink })],
      { bg: T.surfaceAlt, py: 12, px: 18 }),
  );

  /** flat hairline card, radius lg, no shadow (borders-not-shadows). */
  function card(pn, kids, { strip } = {}) {
    const inner = strip
      ? [headerStrip(pn + 'h', strip), col(pn + 'b', kids, { deco: { px: 20, py: 18 }, style: { display: 'flex', gap: '14px' } })]
      : kids;
    return cont(pn, { display: 'flex', flexDirection: 'column', gap: strip ? '0px' : '14px' }, inner,
      { bg: T.surface, hairline: true, radius: radius.lg, ...(strip ? {} : { pad: 20 }) });
  }

  /** list-page heading: in-canvas h1, NOT a coloured band (canon-rulings R2). */
  const pageTitle = (pn, title, sub) => col(pn, [
    txt(pn + 't', title, { size: 24, weight: 600, color: T.ink, ls: '-0.01em', mb: sub ? 6 : 0 }),
    ...(sub ? [txt(pn + 's', sub, { size: 14, weight: 400, color: T.inkSoft })] : []),
  ], { style: { display: 'flex', gap: '2px', marginBottom: '4px' } });

  /** page shell: canvas background + canonical page padding. */
  function pageWrap(pn, kids) {
    const p = cont(pn, { display: 'flex', flexDirection: 'column', gap: '16px', backgroundColor: T.canvas }, kids, { bg: T.canvas });
    p.desktop.stylingBox = JSON.stringify({ paddingTop: '24px', paddingBottom: '48px', paddingLeft: '28px', paddingRight: '28px' });
    return p;
  }

  /**
   * Canonical hand-built table. columns: [{label, w, align?, mono?, strong?, muted?, type?}].
   * rows: array of value arrays; a 'status' column takes {label, tone}.
   * Widths are normalised to percentages so they can never sum past 100%.
   */
  function tableCard(pn, columns, rows, toolbar) {
    const sumW = columns.reduce((a, c) => a + c.w, 0);
    const pct = (w) => (Math.round((w / sumW) * 1000) / 10) + '%';
    const alignOf = (c) => (c.align === 'right' ? 'flex-end' : c.align === 'center' ? 'center' : 'flex-start');

    const header = withBottomBorder(row(pn + 'h',
      columns.map((c, i) => cell(pn + 'hc' + i, pct(c.w),
        txt(pn + 'ht' + i, c.label, { size: 12, weight: 600, color: T.inkMuted, upper: true, ls: '0.04em', align: c.align || 'left', nowrap: true }),
        alignOf(c))),
      { style: { display: 'flex', flexDirection: 'row', flexWrap: 'nowrap', alignItems: 'center', backgroundColor: T.surfaceAlt }, deco: { bg: T.surfaceAlt, py: 12, px: 14 } }));

    const body = rows.map((r, ri) => {
      const cells = columns.map((c, ci) => {
        const v = r[ci];
        const child = c.type === 'status'
          ? pill(`${pn}s${ri}_${ci}`, v.label, v.tone)
          : txt(`${pn}c${ri}_${ci}`, String(v), {
            size: 13.5, weight: c.strong ? 600 : 400,
            color: c.mono ? T.primary : (c.muted ? T.inkMuted : T.ink),
            mono: !!c.mono, align: c.align || 'left', nowrap: true,
          });
        return cell(`${pn}dc${ri}_${ci}`, pct(c.w), child, alignOf(c));
      });
      const rr = row(pn + 'r' + ri, cells, { style: { display: 'flex', flexDirection: 'row', flexWrap: 'nowrap', alignItems: 'center' }, deco: { py: 11, px: 14 } });
      return ri < rows.length - 1 ? withBottomBorder(rr) : rr;
    });

    return cont(pn, { display: 'flex', flexDirection: 'column' }, toolbar ? [toolbar, header, ...body] : [header, ...body],
      { bg: T.surface, hairline: true, radius: radius.lg });
  }

  /** KPI tile strip cell. */
  const kpi = (pn, value, label, tone, widthPct = '23.5%') => col(pn, [
    txt(pn + 'l', label, { size: 12, weight: 600, color: T.inkSoft, mb: 8, nowrap: true }),
    txt(pn + 'v', String(value), { size: 28, weight: 600, color: tone || T.ink, ls: '-0.02em' }),
  ], { deco: { widthPct, bg: T.surface, hairline: true, radius: radius.lg, pad: 18 }, style: { display: 'flex', gap: '2px', backgroundColor: T.surface } });

  /** label/value meta cell (uppercase micro-label over value). */
  const metaCell = (pn, label, value, widthPct) => col(pn, [
    txt(pn + 'l', label, { size: 10.5, weight: 600, color: T.inkSoft, upper: true, ls: '0.04em', mb: 2, nowrap: true }),
    txt(pn + 'v', String(value), { size: 13, weight: 400, color: T.ink }),
  ], { deco: widthPct ? { widthPct } : {}, style: { display: 'flex', gap: '2px' } });

  /** Display-only formSettings. Top labels need span 24 on BOTH cols or short labels wrap. */
  const displayOnlySettings = (layout = 'vertical') => ({
    modelType: null, dataLoaderType: 'none', dataSubmitType: 'none',
    layout, labelCol: { span: 24 }, wrapperCol: { span: 24 }, labelAlign: 'left',
    access: null, permissions: null, version: 7, editMode: 'editable',
    dataLoadersSettings: { none: {}, custom: {} }, dataSubmittersSettings: { none: {} },
  });

  /** Stamp parentId down the tree — missing parentIds render a blank form. */
  function stampTree(list, parentId) {
    for (const c of list || []) {
      c.parentId = parentId;
      if (c.components) stampTree(c.components, c.id);
      if (c.content && c.content.components) stampTree(c.content.components, c.content.id || c.id);
      if (c.header && c.header.components) stampTree(c.header.components, c.header.id || c.id);
    }
  }

  /** Wrap a root node into a complete, parent-stamped display-only form. */
  function form(root, layout) {
    const roots = Array.isArray(root) ? root : [root];
    stampTree(roots, 'root');
    return { components: roots, formSettings: displayOnlySettings(layout) };
  }

  return {
    brand, uid, txt, cont, row, col, withBottomBorder, pill, cell, field, fileUpload,
    messageItem, navItem, bgroup, eyebrow, headerStrip, card, pageTitle, pageWrap,
    tableCard, kpi, metaCell, displayOnlySettings, stampTree, form,
  };
}
