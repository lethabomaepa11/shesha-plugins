#!/usr/bin/env node
/**
 * validate-rules.mjs — enforce data/rules.jsonl against draft form markup.
 *
 * rules.jsonl documents 49 rules, each with a severity. This script closes the
 * loop: every rule with a detector below is checked mechanically, so a documented
 * rule becomes an enforced one. Rules with no detector are reported as requiring
 * manual review rather than silently passing.
 *
 * Detectors live HERE, keyed by rule id — never in the data file. Rules stay
 * declarative; no code is eval'd out of JSONL.
 *
 * Usage:
 *   node scripts/validate-rules.mjs <form.json> [<form.json> ...]
 *   node scripts/validate-rules.mjs <form.json> --generation 0.45
 *   node scripts/validate-rules.mjs <form.json> --strict     # silent-failures also fail
 *   node scripts/validate-rules.mjs <form.json> --json
 *   node scripts/validate-rules.mjs --coverage               # which rules are enforced
 *
 * Exit: 1 on any render-killer (or any silent-failure under --strict), else 0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const argv = process.argv.slice(2);
const takeOpt = (n, d = null) => {
  const i = argv.indexOf(`--${n}`);
  if (i < 0) return d;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : d;
};
const STRICT = argv.includes('--strict');
const JSON_OUT = argv.includes('--json');
const COVERAGE = argv.includes('--coverage');
let GENERATION = takeOpt('generation');
const files = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--generation');

// --- rules -----------------------------------------------------------------
const rulesPath = path.join(ROOT, 'data/rules.jsonl');
if (!fs.existsSync(rulesPath)) {
  console.error(`data/rules.jsonl missing — run: node scripts/build-data.mjs`);
  process.exit(1);
}
const RULES = new Map(
  fs.readFileSync(rulesPath, 'utf8').split('\n').filter((l) => l.trim())
    .map((l) => JSON.parse(l)).map((r) => [r.id, r])
);

// --- markup walk -----------------------------------------------------------
/** Datatable columns and menu entries carry `type` + a uuid `id` and so look like
 *  components, but they are not tree members — no parentId, no version, by design.
 *  `columnType`/`itemType` is the discriminator. */
const isComponent = (n) =>
  n && typeof n === 'object' && !Array.isArray(n) &&
  typeof n.type === 'string' && typeof n.id === 'string' && n.id.length >= 8 &&
  n.columnType === undefined && n.itemType === undefined;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INPUT_TYPES = new Set(['textField', 'textArea', 'numberField', 'dropdown', 'dateField', 'timePicker',
  'checkbox', 'checkboxGroup', 'radio', 'autocomplete', 'entityPicker', 'fileUpload', 'phoneNumberInput',
  'passwordCombo', 'richTextEditor', 'colorPicker', 'iconPicker', 'rate', 'slider', 'switch']);

/** Keys holding component MODELS rather than tree members. A datatable column's
 *  displayComponent/editComponent settings is a component-shaped config object,
 *  not a node in the form tree — it has no parentId and its id is not a tree id.
 *  Walking into these produced false positives on every real production form. */
const MODEL_KEYS = new Set(['displayComponent', 'editComponent', 'createComponent', 'settings']);

/** Every component in the tree, each with its ancestor chain. */
function flatten(root) {
  const out = [];
  const visit = (node, chain) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((n) => visit(n, chain)); return; }
    if (isComponent(node)) {
      out.push({ c: node, chain });
      const next = [...chain, node];
      for (const k of Object.keys(node)) if (!MODEL_KEYS.has(k)) visit(node[k], next);
      return;
    }
    for (const k of Object.keys(node)) if (!MODEL_KEYS.has(k)) visit(node[k], chain);
  };
  visit(root, []);
  return out;
}

const where = (c) => `${c.type}${c.propertyName ? `[${c.propertyName}]` : ''}#${String(c.id).slice(0, 8)}`;

// --- detectors -------------------------------------------------------------
// Each returns an array of violation messages. Empty array = rule passes.
// ctx: { all, root, formSettings, generation, raw }
const DETECTORS = {
  // A buttonGroup without isInline:true renders its items as a collapsed "…" overflow
  // menu instead of a button row. Silent: items are present and wired, so every other
  // gate passes. Measured present in 100% of observed instances and in all 38
  // buttonGroups across the golden/examples/blocks corpus, so absence is a real defect.
  'buttongroup-isinline-or-ellipsis': ({ all }) =>
    all.filter(({ c }) => c.type === 'buttonGroup' && Array.isArray(c.items) && c.items.length > 0 && c.isInline !== true)
       .map(({ c }) => `${where(c)} buttonGroup has no isInline:true — items collapse into a '…' overflow menu`),

  // The rule bans SHORT PLACEHOLDERS (btn1, pr2), not non-UUID formats. Production
  // golden forms use 30-char nanoids throughout and render fine, so a strict UUID
  // test flags valid markup. Check for placeholder-shaped ids instead.
  'id-must-be-uuid': ({ all }) =>
    all.filter(({ c }) => {
      const id = String(c.id);
      if (UUID_RE.test(id)) return false;
      return id.length < 16 || /^[a-z]+\d{0,3}$/i.test(id);
    }).map(({ c }) => `${where(c)} id '${c.id}' looks like a placeholder — use crypto.randomUUID()`),

  'parentid-on-every-component': ({ all }) => {
    const v = [];
    for (const { c } of all) {
      if (c.parentId === undefined || c.parentId === null || c.parentId === '') v.push(`${where(c)} has no parentId`);
    }
    // Cannot compare parentId to the structural parent: wrappers like card.content
    // sit between a component and its logical parent without being components
    // themselves, so a mismatch is not evidence of a bug. The all-root case is.
    const nested = all.filter(({ chain }) => chain.length > 0);
    if (nested.length > 2 && nested.every(({ c }) => c.parentId === 'root')) {
      v.push(`all ${nested.length} nested components have parentId 'root' — stampTree was not run`);
    }
    return v;
  },

  'stamp-current-component-version': ({ all }) =>
    all.filter(({ c }) => !Number.isInteger(c.version))
      .map(({ c }) => `${where(c)} has no integer version`),

  'defaultvalue-is-a-string': ({ all }) =>
    all.filter(({ c }) => 'defaultValue' in c && c.defaultValue !== null && typeof c.defaultValue !== 'string')
      .map(({ c }) => `${where(c)} defaultValue is ${Array.isArray(c.defaultValue) ? 'an array' : typeof c.defaultValue}, must be a string`),

  'propertyname-camelcase': ({ all }) => {
    const v = [];
    for (const { c } of all) {
      if (typeof c.propertyName === 'string' && /^[A-Z]/.test(c.propertyName)) {
        v.push(`${where(c)} propertyName '${c.propertyName}' is PascalCase`);
      }
      for (const col of c.columns || []) {
        if (typeof col.propertyName === 'string' && /^[A-Z]/.test(col.propertyName)) {
          v.push(`${where(c)} column propertyName '${col.propertyName}' is PascalCase — renders blank cells`);
        }
      }
    }
    return v;
  },

  'navigate-needs-target': ({ all }) => {
    const v = [];
    // Navigate has three valid target shapes in production markup: a raw
    // target/targetUrl/url, or navigationType:'form' carrying a formId.
    const checkAction = (ac, label) => {
      if (!ac || ac.actionName !== 'Navigate') return;
      const a = ac.actionArguments || {};
      const raw = a.target ?? a.targetUrl ?? a.url;
      if (typeof raw === 'string' && raw.trim()) return;
      if (raw && typeof raw === 'object') return;
      const f = a.formId;
      if (a.navigationType === 'form' && f && (f.id || (f.name && f.module))) return;
      v.push(`${label} Navigate has no resolvable target (no target/targetUrl, no navigationType:'form' + formId)`);
    };
    for (const { c } of all) {
      checkAction(c.actionConfiguration, where(c));
      for (const it of c.items || []) checkAction(it.actionConfiguration, `${where(c)} item '${it.name || it.label || '?'}'`);
      for (const col of c.columns || []) {
        if (col.columnType === 'action' && col.action === 'navigate' && !col.targetUrl) {
          v.push(`${where(c)} action column '${col.caption || col.propertyName || '?'}' has no targetUrl`);
        }
      }
    }
    return v;
  },

  'buttongroup-owns-every-action': ({ all }) => {
    const v = [];
    const groups = all.filter(({ c }) => c.type === 'buttonGroup');
    const items = groups.flatMap(({ c }) => c.items || []);
    const hasSubmit = items.some((i) => i.actionConfiguration?.actionName === 'Submit');
    const wrongOwner = items.filter((i) => i.actionConfiguration?.actionName === 'Submit'
      && i.actionConfiguration?.actionOwner !== 'shesha.form');
    for (const i of wrongOwner) {
      v.push(`buttonGroup item '${i.name || i.label || '?'}' Submit has actionOwner '${i.actionConfiguration.actionOwner}', must be shesha.form`);
    }
    // a standalone button carrying a form action belongs in the buttonGroup
    for (const { c } of all) {
      if (c.type !== 'button') continue;
      const an = c.actionConfiguration?.actionName;
      if (an && ['Submit', 'Start Edit', 'Cancel Edit', 'Navigate'].includes(an)) {
        v.push(`${where(c)} is a standalone button carrying form action '${an}' — move it into a buttonGroup`);
      }
    }
    if (groups.length && !hasSubmit && items.length) {
      // only a hint when the form clearly has inputs (checked by the floor rule)
    }
    return v;
  },

  'validationerrors-always-present': ({ all }) => {
    const hasRequired = all.some(({ c }) =>
      c.validate?.required === true || c.required === true);
    if (!hasRequired) return [];
    const has = all.some(({ c }) => c.type === 'validationErrors');
    return has ? [] : ['form has required inputs but no validationErrors component'];
  },

  'submit-plus-exit-is-the-floor': ({ all, formSettings }) => {
    const inputs = all.filter(({ c }) => INPUT_TYPES.has(c.type));
    if (!inputs.length) return [];
    if (formSettings?.dataLoaderType === 'none') return [];
    const items = all.filter(({ c }) => c.type === 'buttonGroup').flatMap(({ c }) => c.items || []);
    const names = items.map((i) => i.actionConfiguration?.actionName).filter(Boolean);
    const v = [];
    if (!names.includes('Submit')) v.push('form has inputs but no Submit action in any buttonGroup');
    const exits = ['Navigate', 'Cancel Edit', 'Close', 'Cancel'];
    if (!names.some((n) => exits.includes(n))) v.push('form has inputs but no exit action (Back/Cancel/Close)');
    return v;
  },

  'json-safe-script-strings': ({ all }) => {
    const v = [];
    const SCRIPT_KEYS = /^(on[A-Z]|.*[Ss]cript$|.*[Cc]ode$|style|wrapperStyle|customVisibility|customEnabled)/;
    for (const { c } of all) {
      for (const [k, val] of Object.entries(c)) {
        const s = typeof val === 'string' ? val : (val && val._mode === 'code' ? val._code : null);
        if (typeof s !== 'string' || !SCRIPT_KEYS.test(k)) continue;
        if (s.includes('`')) v.push(`${where(c)}.${k} contains a template literal (backtick)`);
        if (/[‘’“”]/.test(s)) v.push(`${where(c)}.${k} contains smart quotes`);
        // No newline check: after JSON.parse a multi-line script legitimately holds
        // real newlines, and JSON.parse already guarantees the source was escaped.
        // Testing the parsed value flagged every valid multi-line handler.
      }
    }
    return v;
  },

  'code-mode-props-are-objects': ({ all }) => {
    const CODE_PROPS = ['hidden', 'endpoint', 'disabled', 'readOnly'];
    const v = [];
    for (const { c } of all) {
      for (const p of CODE_PROPS) {
        const val = c[p];
        if (typeof val !== 'string') continue;
        if (/\breturn\b|=>|\bdata\?\./.test(val)) {
          v.push(`${where(c)}.${p} holds code as a plain string — use {"_mode":"code","_code":"..."}`);
        }
      }
    }
    return v;
  },

  'mustache-double-braces': ({ raw }) => {
    const v = [];
    // a single-brace {a.b} that is not part of {{...}}
    const re = /(^|[^{])\{([a-zA-Z_$][\w$]*\.[\w$.]+)\}([^}]|$)/g;
    for (const m of raw.matchAll(re)) v.push(`single-brace mustache '{${m[2]}}' — use {{${m[2]}}}`);
    return [...new Set(v)];
  },

  'checkboxgroup-uses-items': ({ all }) =>
    all.filter(({ c }) => c.type === 'checkboxGroup' && Array.isArray(c.values) && !Array.isArray(c.items))
      .map(({ c }) => `${where(c)} uses values[] — checkboxGroup needs items[] of {label,value}`),

  'datacontext-explicit-entitytype': ({ all, generation }) => {
    if (generation === '0.43') return [];
    return all.filter(({ c }) => c.type === 'dataContext' && (c.sourceType === 'Entity' || !c.sourceType))
      .flatMap(({ c }) => {
        const miss = ['entityType', 'sourceType'].filter((p) => !c[p]);
        return miss.length ? [`${where(c)} missing ${miss.join(' + ')} — causes HTTP 500 on page load`] : [];
      });
  },

  'data-wrapper-by-generation': ({ all, generation }) => {
    if (!generation) return [];
    const want = generation === '0.43' ? 'datatableContext' : 'dataContext';
    const v = [];
    for (const { c, chain } of all) {
      if (c.type !== 'datatable' && c.type !== 'datalist') continue;
      const wrapped = chain.some((a) => a.type === want);
      if (!wrapped) {
        const wrong = chain.find((a) => a.type === 'dataContext' || a.type === 'datatableContext');
        v.push(`${where(c)} is not inside a ${want}${wrong ? ` (found ${wrong.type} — wrong for ${generation})` : ''}`);
      }
    }
    return v;
  },

  'splits-are-flex-containers': ({ all }) =>
    all.filter(({ c }) => {
      const d = c.desktop || c;
      const dir = d.flexDirection ?? c.flexDirection;
      const disp = d.display ?? c.display;
      return c.type === 'container' && dir && disp !== 'flex';
    }).map(({ c }) => `${where(c)} sets flexDirection without display:'flex' — children will stack`),

  'hidden-not-customvisibility': ({ all, generation }) => {
    if (generation === '0.43') return [];
    return all.filter(({ c }) => c.customVisibility != null && c.customVisibility !== '')
      .map(({ c }) => `${where(c)} uses customVisibility — ignored on the modern renderer, use code-mode hidden`);
  },

  'inline-edit-column-editor-shape': ({ all }) => {
    const v = [];
    for (const { c } of all) {
      for (const col of c.columns || []) {
        for (const key of ['editComponent', 'createComponent']) {
          const e = col[key];
          if (!e) continue;
          if (e.type === '[default]') {
            v.push(`${where(c)} column '${col.propertyName || col.caption}' ${key} is [default] — only displayComponent resolves it`);
          } else if (e.type && e.type !== '[not-editable]' && !e.settings) {
            v.push(`${where(c)} column '${col.propertyName || col.caption}' ${key} is a flat model — needs a settings wrapper`);
          }
        }
      }
    }
    return v;
  },

  'human-readable-labels': ({ all }) =>
    all.filter(({ c }) => INPUT_TYPES.has(c.type) && c.hideLabel !== true
      && (!c.label || c.label === c.propertyName || c.label === c.componentName))
      .map(({ c }) => `${where(c)} label is missing or equals its propertyName`),

  'utf8-bom-free': ({ raw }) =>
    raw.charCodeAt(0) === 0xfeff ? ['file starts with a UTF-8 BOM'] : [],
};

// --- coverage report -------------------------------------------------------
if (COVERAGE) {
  const bySev = { 'render-killer': [], 'silent-failure': [], quality: [] };
  for (const r of RULES.values()) (bySev[r.severity] || bySev.quality).push(r);
  console.log(`# rule coverage — ${Object.keys(DETECTORS).length} of ${RULES.size} rules mechanically enforced\n`);
  for (const [sev, list] of Object.entries(bySev)) {
    const on = list.filter((r) => DETECTORS[r.id]);
    console.log(`== ${sev}: ${on.length}/${list.length} enforced ==`);
    for (const r of list) console.log(`  ${DETECTORS[r.id] ? '[x]' : '[ ]'} ${r.id}`);
    console.log('');
  }
  const orphans = Object.keys(DETECTORS).filter((id) => !RULES.has(id));
  if (orphans.length) console.log(`!! detectors with no matching rule: ${orphans.join(', ')}`);
  process.exit(0);
}

if (!files.length) {
  console.error('usage: validate-rules.mjs <form.json> [...] [--generation 0.43|0.45] [--strict] [--json]');
  console.error('       validate-rules.mjs --coverage');
  process.exit(1);
}

// --- run -------------------------------------------------------------------
const results = [];
for (const file of files) {
  const raw = fs.readFileSync(file, 'utf8');
  let parsed;
  try { parsed = JSON.parse(raw.replace(/^﻿/, '')); }
  catch (e) { results.push({ file, error: `unparseable: ${e.message}`, violations: [] }); continue; }

  let markup = parsed;
  if (typeof parsed.markup === 'string') markup = JSON.parse(parsed.markup);
  else if (parsed.markup) markup = parsed.markup;

  const all = flatten(markup.components ?? markup);
  const formSettings = markup.formSettings ?? parsed.formSettings ?? null;

  // infer the generation when not supplied — the wrapper type is the tell
  let generation = GENERATION;
  if (!generation) {
    const types = new Set(all.map(({ c }) => c.type));
    if (types.has('datatableContext')) generation = '0.43';
    else if (types.has('dataContext')) generation = '0.45';
  }

  const ctx = { all, root: markup, formSettings, generation, raw };
  const violations = [];
  for (const [id, fn] of Object.entries(DETECTORS)) {
    const rule = RULES.get(id);
    if (!rule) continue;
    if (rule.generation && generation && !rule.generation.includes(generation)) continue;
    let found = [];
    try { found = fn(ctx) || []; }
    catch (e) { found = [`detector threw: ${e.message}`]; }
    for (const msg of found) violations.push({ rule: id, title: rule.title, severity: rule.severity, message: msg });
  }
  results.push({ file, generation, componentCount: all.length, violations });
}

// --- report ----------------------------------------------------------------
const SEV_ORDER = ['render-killer', 'silent-failure', 'quality'];
const MARK = { 'render-killer': '[!]', 'silent-failure': '[~]', quality: '[.]' };

if (JSON_OUT) {
  console.log(JSON.stringify({ strict: STRICT, results }, null, 2));
} else {
  for (const r of results) {
    console.log(`\n# ${r.file}`);
    if (r.error) { console.log(`  !! ${r.error}`); continue; }
    console.log(`  ${r.componentCount} components · generation ${r.generation || 'undetermined'}`);
    if (!r.violations.length) { console.log('  PASS — no rule violations'); continue; }
    for (const sev of SEV_ORDER) {
      const list = r.violations.filter((v) => v.severity === sev);
      if (!list.length) continue;
      console.log(`\n  ${MARK[sev]} ${sev} (${list.length})`);
      const byRule = new Map();
      for (const v of list) {
        if (!byRule.has(v.rule)) byRule.set(v.rule, { title: v.title, msgs: [] });
        byRule.get(v.rule).msgs.push(v.message);
      }
      for (const [id, { title, msgs }] of byRule) {
        console.log(`      ${title}  (${id})`);
        for (const m of msgs.slice(0, 8)) console.log(`        - ${m}`);
        if (msgs.length > 8) console.log(`        ... and ${msgs.length - 8} more`);
      }
    }
  }
  const enforced = Object.keys(DETECTORS).filter((id) => RULES.has(id)).length;
  const manual = RULES.size - enforced;
  console.log(`\n${enforced}/${RULES.size} rules enforced mechanically · ${manual} require manual review (see --coverage)`);
}

const killers = results.reduce((a, r) => a + r.violations.filter((v) => v.severity === 'render-killer').length, 0);
const silent = results.reduce((a, r) => a + r.violations.filter((v) => v.severity === 'silent-failure').length, 0);
const errored = results.some((r) => r.error);
process.exit(errored || killers > 0 || (STRICT && silent > 0) ? 1 : 0);
