// Compact component-tree dump for a form — from a local file or straight off the backend.
// Reading a whole markup file to answer "what's in this form?" is a context trap; this prints
// the shape in a few dozen lines.
//
//   node inspect-form.mjs <markup.json> [--styles] [--depth N]
//   node inspect-form.mjs --module <mod> --name <form> [--base <url>] [--token <file>]
//   node inspect-form.mjs --id <guid> [--base <url>] [--token <file>]
//
// Flags: --styles  also show which style channels each node carries (desktop/style/stylingBox)
//        --depth N limit tree depth

import fs from 'fs';

const argv = process.argv.slice(2);
const VALUE_FLAGS = new Set(['module', 'name', 'base', 'token', 'id', 'depth']);
const flag = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const has = (n) => argv.includes('--' + n);

let file;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) { if (VALUE_FLAGS.has(a.slice(2))) i++; continue; }
  file = a; break;
}

const SHOW_STYLES = has('styles');
const MAX_DEPTH = parseInt(flag('depth', '99'), 10);
const BASE = (flag('base', process.env.SHESHA_BASE_URL || 'http://localhost:21021')).replace(/\/$/, '');
const TOKEN_FILE = flag('token', process.env.SHESHA_TOKEN_FILE || './access-token');

function unwrap(o) {
  let d = o;
  if (typeof d.markup === 'string') d = JSON.parse(d.markup);
  else if (d.markup && typeof d.markup === 'object') d = d.markup;
  if (d.result) d = typeof d.result.markup === 'string' ? JSON.parse(d.result.markup) : d.result;
  return d;
}

async function fetchMarkup() {
  const token = fs.readFileSync(TOKEN_FILE, 'utf8').replace(/^﻿/, '').trim();
  const H = { Authorization: 'Bearer ' + token };
  const id = flag('id'), mod = flag('module'), name = flag('name');
  const route = id
    ? `/api/services/Shesha/FormConfiguration/GetJson?id=${encodeURIComponent(id)}`
    : `/api/services/Shesha/FormConfiguration/GetByName?module=${encodeURIComponent(mod)}&name=${encodeURIComponent(name)}`;
  const res = await fetch(BASE + route, { headers: H });
  if (!res.ok) { console.error(`FAIL ${res.status} on ${route}`); process.exit(1); }
  return unwrap(await res.json());
}

function channels(c) {
  const out = [];
  if (c.desktop && Object.keys(c.desktop).length) out.push('desktop:' + Object.keys(c.desktop).join('/'));
  if (typeof c.style === 'string' && c.style.trim()) out.push('style-fn');
  if (c.stylingBox || c.desktop?.stylingBox) out.push('stylingBox');
  if (c.customStyle) out.push('customStyle');
  return out.length ? '  {' + out.join(' ') + '}' : '';
}

function line(c, depth, slot) {
  const pad = '  '.repeat(depth);
  const label = c.propertyName || c.componentName || '';
  const bits = [];
  if (c.version === undefined || c.version === null) bits.push('NO-VERSION');
  else bits.push('v' + c.version);
  if (c.hidden) bits.push('hidden');
  if (c.editMode) bits.push(c.editMode);
  if (c.type === 'buttonGroup') bits.push(c.isInline === true ? 'inline' : 'NOT-INLINE');
  if (Array.isArray(c.items)) bits.push(c.items.length + ' items');
  const txt = c.type === 'text' && c.content ? ` "${String(c.content).slice(0, 34)}"` : '';
  return `${pad}${slot ? slot + ' ' : ''}${c.type}${label ? '[' + label + ']' : ''} (${bits.join(' ')})${txt}${SHOW_STYLES ? channels(c) : ''}`;
}

const counts = {};
let total = 0, issues = [];

function walk(list, depth, slot) {
  for (const c of list || []) {
    if (!c || typeof c !== 'object') continue;
    total++;
    counts[c.type] = (counts[c.type] || 0) + 1;
    if (!Number.isInteger(c.version)) issues.push(`${c.type}[${c.propertyName || c.id}] has no integer version`);
    if (c.parentId === undefined || c.parentId === null || c.parentId === '') issues.push(`${c.type}[${c.propertyName || c.id}] has no parentId`);
    if (c.type === 'buttonGroup' && c.isInline !== true && Array.isArray(c.items) && c.items.length) {
      issues.push(`buttonGroup[${c.propertyName || c.id}] missing isInline:true — items collapse to a "…" menu`);
    }
    if (depth <= MAX_DEPTH) console.log(line(c, depth, slot));
    walk(c.components, depth + 1);
    if (c.header?.components) walk(c.header.components, depth + 1, '<header>');
    if (c.content?.components) walk(c.content.components, depth + 1, '<content>');
  }
}

const d = file ? unwrap(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''))) : await fetchMarkup();
const fs2 = d.formSettings || {};
console.log(`# ${file || flag('name') || flag('id')}`);
console.log(`formSettings: modelType=${JSON.stringify(fs2.modelType)} loader=${fs2.dataLoaderType} layout=${fs2.layout} labelCol=${JSON.stringify(fs2.labelCol)} labelAlign=${fs2.labelAlign} access=${JSON.stringify(fs2.access)}`);
const displayOnly = fs2.dataLoaderType === 'none' && (fs2.modelType === null || fs2.modelType === undefined);
console.log(`kind: ${displayOnly ? 'DISPLAY-ONLY' : 'entity-bound'}`);
console.log('');
walk(d.components, 0);
console.log('');
console.log(`total ${total} components — ` + Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(' '));
if (issues.length) {
  console.log('');
  console.log(`${issues.length} issue(s):`);
  for (const i of [...new Set(issues)].slice(0, 15)) console.log('  ! ' + i);
}
