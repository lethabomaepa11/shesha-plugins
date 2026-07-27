// Create-or-update-in-place push for a non-versioned (0.45-class) backend, with
// pre-push safety checks and a mandatory re-fetch verify.
//
//   node push-form.mjs <markup.json> --module <mod> --name <form> [--label "<label>"] \
//        [--base <url>] [--token <token-file>] [--module-id <guid>] [--dry-run]
//
// Defaults: --base http://localhost:21021, --token ./access-token.
// Env fallbacks: SHESHA_BASE_URL, SHESHA_TOKEN_FILE, SHESHA_MODULE.
//
// Update-in-place is the whole point: GetByName -> reuse the id -> PUT UpdateMarkup preserves
// the formId. Delete-then-create mints a new id and silently breaks gallery rows, menu items,
// subForm references and any copied link (references/api.md 7.5).
//
// Versioned (0.43-class) backends are REFUSED — they need the draft/publish lifecycle in
// references/version-lifecycle.md, not this script.

import fs from 'fs';

const argv = process.argv.slice(2);
const VALUE_FLAGS = new Set(['module', 'name', 'label', 'base', 'token', 'module-id']);
const flag = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const has = (n) => argv.includes('--' + n);

// First positional: skip every flag and the value of any value-taking flag.
let markupFile;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) { if (VALUE_FLAGS.has(a.slice(2))) i++; continue; }
  markupFile = a; break;
}
const MODULE = flag('module', process.env.SHESHA_MODULE);
const NAME = flag('name');
const LABEL = flag('label', NAME);
const BASE = (flag('base', process.env.SHESHA_BASE_URL || 'http://localhost:21021')).replace(/\/$/, '');
const TOKEN_FILE = flag('token', process.env.SHESHA_TOKEN_FILE || './access-token');
let MODULE_ID = flag('module-id');
const DRY = has('dry-run');

if (!markupFile || !MODULE || !NAME) {
  console.error('usage: node push-form.mjs <markup.json> --module <mod> --name <form> [--label "..."] [--base <url>] [--token <file>] [--module-id <guid>] [--dry-run]');
  process.exit(2);
}

// ---- pre-push safety: the checks that caught real breakage ----
const raw = fs.readFileSync(markupFile, 'utf8').replace(/^﻿/, '');
let parsed;
try { parsed = JSON.parse(raw); } catch (e) { console.error('FAIL markup is not valid JSON:', e.message); process.exit(1); }
if (parsed.markup && typeof parsed.markup === 'object') parsed = parsed.markup;
if (!Array.isArray(parsed.components) || !parsed.formSettings) {
  console.error('FAIL markup missing components[] / formSettings');
  process.exit(1);
}

const ids = [], missingParent = [], noVersion = [];
(function walk(list) {
  for (const c of list || []) {
    if (!c || typeof c !== 'object') continue;
    ids.push(c.id);
    if (c.parentId === undefined || c.parentId === null || c.parentId === '') missingParent.push(c.propertyName || c.id);
    if (!Number.isInteger(c.version)) noVersion.push(c.type + ':' + (c.propertyName || c.id));
    if (c.components) walk(c.components);
    if (c.content && c.content.components) walk(c.content.components);
    if (c.header && c.header.components) walk(c.header.components);
  }
})(parsed.components);

const dupes = [...new Set(ids.filter((v, i) => ids.indexOf(v) !== i))];
const fail = [];
if (dupes.length) fail.push(`duplicate component ids (renders blank): ${dupes.slice(0, 5).join(', ')}`);
if (missingParent.length) fail.push(`missing parentId (renders blank): ${missingParent.slice(0, 5).join(', ')}`);
if (noVersion.length) fail.push(`no integer version (drops styling / crashes migration): ${noVersion.slice(0, 5).join(', ')}`);
// Round-trip the exact body shape the API receives.
try { JSON.parse(JSON.stringify({ markup: JSON.stringify(parsed) })); }
catch (e) { fail.push('markup does not survive the stringify round-trip: ' + e.message); }

if (fail.length) { for (const f of fail) console.error('FAIL ' + f); process.exit(1); }

const markup = JSON.stringify(parsed);
console.log(`checks OK — ${ids.length} components, ${markup.length} chars`);
if (DRY) { console.log('DRY RUN — nothing pushed'); process.exit(0); }

// ---- backend ----
const token = fs.readFileSync(TOKEN_FILE, 'utf8').replace(/^﻿/, '').trim();
const H = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };

async function req(method, route, body) {
  const res = await fetch(BASE + route, { method, headers: H, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch { j = { raw: text }; }
  return { ok: res.ok, status: res.status, j };
}

const byName = () => req('GET', `/api/services/Shesha/FormConfiguration/GetByName?module=${encodeURIComponent(MODULE)}&name=${encodeURIComponent(NAME)}`);

async function resolveModuleId() {
  if (MODULE_ID) return MODULE_ID;
  // `app` namespace — Shesha/Module/GetAll 404s.
  const r = await req('GET', '/api/services/app/Module/GetAll');
  if (!r.ok) { console.error('FAIL Module/GetAll', r.status, JSON.stringify(r.j).slice(0, 300)); process.exit(1); }
  const list = r.j.result?.items || r.j.result || [];
  const hit = list.find((m) => (m.name || '').toLowerCase() === MODULE.toLowerCase());
  if (!hit) { console.error(`FAIL module "${MODULE}" not found on ${BASE}`); process.exit(1); }
  return hit.id;
}

async function main() {
  let id = null, existed = false;
  const found = await byName();
  if (found.ok && found.j.result?.id) {
    id = found.j.result.id;
    existed = true;
    // A versioned backend needs the lifecycle, not a bare UpdateMarkup.
    if (found.j.result.versionStatus !== undefined && found.j.result.versionStatus !== null) {
      console.error(`FAIL "${NAME}" is on a VERSIONED backend (versionStatus=${found.j.result.versionStatus}, versionNo=${found.j.result.versionNo}).`);
      console.error('      Use the draft/publish lifecycle in references/version-lifecycle.md — this script is for non-versioned backends only.');
      process.exit(1);
    }
  }

  if (!id) {
    MODULE_ID = await resolveModuleId();
    const c = await req('POST', '/api/services/Shesha/FormConfiguration/Create', { moduleId: MODULE_ID, name: NAME, label: LABEL });
    if (!c.ok) { console.error('FAIL Create', c.status, JSON.stringify(c.j).slice(0, 400)); process.exit(1); }
    id = c.j.result?.id;
    if (!id) { console.error('FAIL Create returned no id:', JSON.stringify(c.j).slice(0, 300)); process.exit(1); }
  }

  // UpdateMarkup is PUT — POST returns 405.
  const up = await req('PUT', '/api/services/Shesha/FormConfiguration/UpdateMarkup', { id, markup });
  if (!up.ok) { console.error('FAIL UpdateMarkup', up.status, JSON.stringify(up.j).slice(0, 400)); process.exit(1); }

  // The 200 proves nothing — re-fetch and compare (references/verification.md 1).
  const after = await byName();
  const got = after.j?.result?.markup;
  if (!after.ok || typeof got !== 'string') { console.error('FAIL verify re-fetch returned no markup'); process.exit(1); }

  let sentCount = ids.length, gotCount = 0;
  try {
    const g = JSON.parse(got);
    (function w(l) { for (const c of l || []) { gotCount++; if (c.components) w(c.components); if (c.content?.components) w(c.content.components); if (c.header?.components) w(c.header.components); } })(g.components);
  } catch { /* leave gotCount 0 → reported as a mismatch below */ }

  const verdict = gotCount === sentCount ? 'OK' : `MISMATCH (sent ${sentCount}, got ${gotCount})`;
  console.log(`${existed ? 'UPDATED' : 'CREATED'} ${MODULE}/${NAME}  id=${id}  components=${sentCount}  verify=${verdict}`);
  console.log(`  route: ${BASE.replace(/:\d+$/, '')}  /dynamic/${MODULE}/${NAME}`);
  if (verdict !== 'OK') process.exit(1);
}

main().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
