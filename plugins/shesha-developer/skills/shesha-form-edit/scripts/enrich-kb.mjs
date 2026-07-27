#!/usr/bin/env node
/**
 * enrich-kb.mjs — add an OBSERVED layer to the component KB by mining real form markup.
 *
 * Source parsing (generate-component-kb.js) yields the component CONTRACT: which
 * components exist, and what props their TypeScript interfaces declare. Three things
 * it structurally cannot yield:
 *
 *   1. initModel defaults   — initModel is a function body, not a literal
 *   2. react-factory schemas — settings rendered by a React component, nothing to parse
 *   3. style capability      — which components actually carry v7 breakpoint blocks
 *
 * All three are recoverable by OBSERVATION: mine real forms, count what's there.
 *
 * This script never overwrites source-derived fields. It writes a single `observed`
 * block per component, so contract and observation stay distinguishable.
 *
 * Usage:
 *   node scripts/enrich-kb.mjs --backend http://localhost:21021 [--user admin] [--pass 123qwe]
 *   node scripts/enrich-kb.mjs --corpus <dir-of-form-json> [--corpus <dir> ...]
 *   node scripts/enrich-kb.mjs --backend <url> --corpus <dir>      # both, merged
 *
 * Options:
 *   --kb <dir>       component-kb directory (default: assets/components-kb)
 *   --label <name>   corpus label recorded in provenance (default: derived)
 *   --dry            report only, write nothing
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// --- args ------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, dflt = null) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};
const optAll = (name) => argv.reduce((a, v, i) => (v === `--${name}` && argv[i + 1] ? [...a, argv[i + 1]] : a), []);
const flag = (name) => argv.includes(`--${name}`);

const BACKEND = opt('backend');
const CORPORA = optAll('corpus');
const KB_DIR = path.resolve(ROOT, opt('kb', 'assets/components-kb'));
const DRY = flag('dry');

if (!BACKEND && !CORPORA.length) {
  console.error('usage: enrich-kb.mjs --backend <url> | --corpus <dir> [--kb <dir>] [--dry]');
  process.exit(1);
}
if (!fs.existsSync(KB_DIR)) {
  console.error(`KB directory not found: ${KB_DIR}`);
  process.exit(1);
}

// --- thresholds ------------------------------------------------------------
// A prop counts as a stable default when it is present on most instances AND its
// modal value dominates. Below these it is a usage pattern, not a default.
const PRESENCE_MIN = 0.8;
const MODAL_MIN = 0.8;
const MIN_INSTANCES = 3;   // fewer than this and "default" is noise

// --- collect markup --------------------------------------------------------
/** A real component carries both a `type` and a uuid-ish `id`. Style sub-objects
 *  also carry `type` (e.g. border type), hence the id length guard. */
const isComponent = (n) =>
  n && typeof n === 'object' && !Array.isArray(n) &&
  typeof n.type === 'string' && typeof n.id === 'string' && n.id.length >= 8;

const BREAKPOINTS = ['desktop', 'tablet', 'mobile'];
const SKIP_PROPS = new Set(['components', 'id', 'parentId']);

const obs = new Map(); // type -> aggregate

function record(node, formName) {
  const t = node.type;
  if (!obs.has(t)) {
    obs.set(t, { instances: 0, forms: new Set(), props: new Map(), withStyleBlocks: 0, versions: new Map() });
  }
  const e = obs.get(t);
  e.instances++;
  e.forms.add(formName);
  if (BREAKPOINTS.some((b) => node[b] && typeof node[b] === 'object')) e.withStyleBlocks++;
  if (node.version !== undefined) e.versions.set(node.version, (e.versions.get(node.version) || 0) + 1);

  for (const [k, v] of Object.entries(node)) {
    if (SKIP_PROPS.has(k)) continue;
    if (!e.props.has(k)) e.props.set(k, { n: 0, values: new Map() });
    const p = e.props.get(k);
    p.n++;
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) {
      const key = JSON.stringify(v);
      if (key.length <= 48) p.values.set(key, (p.values.get(key) || 0) + 1);
    }
  }
}

function walk(node, formName) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((n) => walk(n, formName)); return; }
  if (isComponent(node)) record(node, formName);
  for (const k of Object.keys(node)) walk(node[k], formName);
}

function ingestMarkup(markup, formName, stats) {
  try {
    walk(typeof markup === 'string' ? JSON.parse(markup) : markup, formName);
    stats.ok++;
  } catch (err) {
    stats.fail++;
    stats.failures.push(`${formName}: ${err.message}`);
  }
}

// --- sources ---------------------------------------------------------------
async function fromBackend(baseUrl) {
  const base = baseUrl.replace(/\/$/, '');
  const user = opt('user', 'admin');
  const pass = opt('pass', '123qwe');

  const authRes = await fetch(`${base}/api/TokenAuth/Authenticate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userNameOrEmailAddress: user, password: pass }),
  });
  if (!authRes.ok) throw new Error(`auth failed: HTTP ${authRes.status}`);
  const token = (await authRes.json())?.result?.accessToken;
  if (!token) throw new Error('auth returned no accessToken');

  const listRes = await fetch(
    `${base}/api/services/Shesha/FormConfiguration/GetAll?MaxResultCount=5000`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!listRes.ok) throw new Error(`GetAll failed: HTTP ${listRes.status}`);
  const body = await listRes.json();
  const items = body?.result?.items || body?.result || [];

  const stats = { ok: 0, fail: 0, failures: [] };
  for (const f of items) {
    if (!f.markup) continue;
    ingestMarkup(f.markup, f.name || f.id, stats);
  }
  return { label: new URL(base).host, count: stats.ok, stats };
}

function fromCorpusDir(dir) {
  const stats = { ok: 0, fail: 0, failures: [] };
  const walkDir = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) { walkDir(p); continue; }
      if (!entry.name.endsWith('.json') || entry.name.startsWith('_')) continue;
      try {
        let raw = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (typeof raw.markup === 'string') raw = JSON.parse(raw.markup);
        else if (raw.markup) raw = raw.markup;
        ingestMarkup(raw, entry.name, stats);
      } catch (err) {
        stats.fail++;
        stats.failures.push(`${entry.name}: ${err.message}`);
      }
    }
  };
  walkDir(dir);
  return { label: path.basename(dir), count: stats.ok, stats };
}

// --- derive ----------------------------------------------------------------
function deriveObserved(type, e) {
  const n = e.instances;
  const stableDefaults = {};
  const propsSeen = {};

  for (const [prop, p] of [...e.props.entries()].sort()) {
    propsSeen[prop] = +(p.n / n).toFixed(3);
    if (n < MIN_INSTANCES || p.n / n < PRESENCE_MIN || !p.values.size) continue;
    const [val, count] = [...p.values.entries()].sort((a, b) => b[1] - a[1])[0];
    if (count / n >= MODAL_MIN) {
      try { stableDefaults[prop] = JSON.parse(val); } catch { /* skip unparseable */ }
    }
  }

  const versions = Object.fromEntries([...e.versions.entries()].sort((a, b) => b[1] - a[1]));

  return {
    instances: n,
    formsSeenIn: e.forms.size,
    styleBlockRate: +(e.withStyleBlocks / n).toFixed(3),
    versionsSeen: versions,
    propsSeen,
    stableDefaults,
  };
}

// --- run -------------------------------------------------------------------
const sources = [];
if (BACKEND) sources.push(await fromBackend(BACKEND));
for (const c of CORPORA) sources.push(fromCorpusDir(path.resolve(c)));

const totalForms = sources.reduce((a, s) => a + s.count, 0);
const totalInstances = [...obs.values()].reduce((a, e) => a + e.instances, 0);

console.log(`corpus:    ${totalForms} forms from ${sources.map((s) => s.label).join(', ')}`);
console.log(`observed:  ${obs.size} component types, ${totalInstances} instances`);
for (const s of sources) if (s.stats.fail) console.log(`  !! ${s.label}: ${s.stats.fail} unparseable`);

// merge into KB
const kbFiles = fs.readdirSync(KB_DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_'));
let enriched = 0, noData = 0;
const styleCorrections = [];
const unknownTypes = new Set(obs.keys());

for (const file of kbFiles) {
  const p = path.join(KB_DIR, file);
  const kb = JSON.parse(fs.readFileSync(p, 'utf8'));
  unknownTypes.delete(kb.type);
  const e = obs.get(kb.type);
  if (!e) { noData++; continue; }

  const observed = deriveObserved(kb.type, e);

  // the correction that matters most: hasStandardAppearance is a source-derived
  // boolean that badly understates reality. Surface the disagreement.
  if (observed.styleBlockRate >= 0.5 && !kb.hasStandardAppearance) {
    styleCorrections.push([kb.type, observed.instances, observed.styleBlockRate]);
  }

  kb.observed = observed;
  enriched++;
  if (!DRY) fs.writeFileSync(p, JSON.stringify(kb, null, 2) + '\n');
}

const meta = {
  generatedAt: new Date().toISOString(),
  corpusName: opt('label', 'default'),
  sources: sources.map((s) => ({ label: s.label, forms: s.count })),
  totalForms,
  totalInstances,
  typesObserved: obs.size,
  typesEnriched: enriched,
  typesWithNoData: noData,
  observedButNotInKb: [...unknownTypes].sort(),
  thresholds: { PRESENCE_MIN, MODAL_MIN, MIN_INSTANCES },
};
if (!DRY) fs.writeFileSync(path.join(KB_DIR, '_observed-meta.json'), JSON.stringify(meta, null, 2) + '\n');

console.log(`enriched:  ${enriched} components  (${noData} had no instances in this corpus)`);
if (unknownTypes.size) {
  console.log(`unknown:   observed but absent from KB: ${[...unknownTypes].join(', ')}`);
  console.log(`           (some are real KB gaps; some are nested config objects that`);
  console.log(`            carry type+id and pass the component heuristic — verify before acting)`);
}

if (styleCorrections.length) {
  console.log(`\n== hasStandardAppearance=false but style blocks observed (${styleCorrections.length}) ==`);
  console.log('   ' + 'type'.padEnd(26) + 'inst'.padStart(6) + '  rate');
  for (const [t, n, r] of styleCorrections.sort((a, b) => b[2] - a[2] || b[1] - a[1])) {
    console.log('   ' + t.padEnd(26) + String(n).padStart(6) + `  ${(r * 100).toFixed(0)}%`);
  }
  console.log('\n   These components ARE styleable in practice. Consumers should read');
  console.log('   observed.styleBlockRate, not hasStandardAppearance.');
}
if (DRY) console.log('\n(--dry: nothing written)');
