#!/usr/bin/env node
/**
 * search.mjs — the retrieval router for shesha-form-edit.
 *
 * Replaces exact-key lookup with scored, multi-domain search over the compiled
 * data layer (data/*.jsonl, built by build-data.mjs). Knowledge that used to
 * require knowing which reference file to open is now retrievable by describing
 * the problem.
 *
 * Domains indexed: component · archetype · block · theme · topic · symptom ·
 *                  componentDoc · rule · antipattern
 *
 * MODES
 *   search  (default)  node scripts/search.mjs <query...>
 *   plan               node scripts/search.mjs --plan <form.json>
 *   build              node scripts/search.mjs --build "<request>"
 *
 * OPTIONS
 *   --domain a,b     restrict to these domains
 *   --generation X   0.43 | 0.45 — drops rows that do not apply to that generation
 *   --top N          results per domain (default 5)
 *   --json           machine-readable output
 *
 * Exit 1 when a search returns nothing, so a miss is loud rather than silent.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');

// --- args ------------------------------------------------------------------
const argv = process.argv.slice(2);
const takeOpt = (n, d = null) => {
  const i = argv.indexOf(`--${n}`);
  if (i < 0) return d;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : d;
};
const JSON_OUT = argv.includes('--json');
const TOP = parseInt(takeOpt('top', '5'), 10);
const GENERATION = takeOpt('generation');
const DOMAINS = takeOpt('domain') ? takeOpt('domain').split(',').map((s) => s.trim()) : null;
const PLAN_FILE = takeOpt('plan');
const BUILD_REQ = takeOpt('build');

const OPT_NAMES = ['domain', 'generation', 'top', 'plan', 'build'];
const freeArgs = argv.filter((a, i) => {
  if (a.startsWith('--')) return false;
  const prev = argv[i - 1];
  return !(prev && prev.startsWith('--') && OPT_NAMES.includes(prev.slice(2)));
});

if (!PLAN_FILE && !BUILD_REQ && !freeArgs.length) {
  console.error('usage: search.mjs <query...> | --plan <form.json> | --build "<request>"');
  console.error('       [--domain a,b] [--generation 0.43|0.45] [--top N] [--json]');
  process.exit(1);
}
if (!fs.existsSync(DATA)) {
  console.error(`data layer missing at ${DATA} — run: node scripts/build-data.mjs`);
  process.exit(1);
}

// --- load corpus -----------------------------------------------------------
const rows = [];
for (const f of fs.readdirSync(DATA)) {
  if (!f.endsWith('.jsonl')) continue;
  const lines = fs.readFileSync(path.join(DATA, f), 'utf8').split('\n');
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); }
    catch { console.error(`  !! ${f}:${i + 1} invalid JSON, skipped`); }
  }
}

/** A rule/antipattern with `generation: "0.43"` (or `["0.43"]`) does not apply to 0.45.
 *  `generation: null` means it applies to both.
 *  Accepts a STRING or an ARRAY: the hand-authored rows use strings while this predicate
 *  originally required arrays, which silently dropped every generation-stamped rule from any
 *  --generation query — knowledge present but unreachable. Normalise instead of assuming. */
const appliesToGeneration = (r) => {
  if (!GENERATION || !r.generation) return true;
  const gens = Array.isArray(r.generation) ? r.generation : [r.generation];
  return gens.map(String).includes(String(GENERATION));
};

// --- tokenizer -------------------------------------------------------------
/** Splits on non-alphanumerics but ALSO emits camelCase parts and the dotted
 *  original, so "quick search" matches `datatable.quickSearch`. */
function tokenize(s) {
  if (!s) return [];
  const out = [];
  for (const raw of String(s).toLowerCase().split(/[^a-z0-9.]+/)) {
    if (!raw) continue;
    out.push(raw);
    if (raw.includes('.')) out.push(...raw.split('.').filter(Boolean));
  }
  for (const m of String(s).matchAll(/[a-z]+|[A-Z][a-z]*/g)) {
    const t = m[0].toLowerCase();
    if (t.length > 1) out.push(t);
  }
  return out;
}

// --- BM25 ------------------------------------------------------------------
const K1 = 1.5, B = 0.75;
const docs = rows.map((r) => tokenize(`${r.id} ${r.title || ''} ${r.text || ''}`));
const avgLen = docs.reduce((a, d) => a + d.length, 0) / (docs.length || 1);
const df = new Map();
for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) || 0) + 1);
const N = docs.length;
const tf = docs.map((d) => { const m = new Map(); for (const t of d) m.set(t, (m.get(t) || 0) + 1); return m; });

function score(qTokens, i) {
  const len = docs[i].length || 1;
  let s = 0;
  for (const q of qTokens) {
    const f = tf[i].get(q);
    if (!f) continue;
    const idf = Math.log(1 + (N - df.get(q) + 0.5) / (df.get(q) + 0.5));
    s += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + B * (len / avgLen))));
  }
  // exact id match is a strong signal BM25 alone under-weights
  if (qTokens.includes(String(rows[i].id).toLowerCase())) s += 8;
  return s;
}

function search(query, { domains = DOMAINS, top = TOP } = {}) {
  const q = tokenize(query);
  const hits = rows
    .map((r, i) => ({ row: r, s: score(q, i) }))
    .filter((h) => h.s > 0 && appliesToGeneration(h.row))
    .filter((h) => !domains || domains.includes(h.row.domain))
    .sort((a, b) => b.s - a.s);
  const byDomain = new Map();
  for (const h of hits) {
    if (!byDomain.has(h.row.domain)) byDomain.set(h.row.domain, []);
    const list = byDomain.get(h.row.domain);
    if (list.length < top) list.push(h);
  }
  return byDomain;
}

// --- renderers -------------------------------------------------------------
const SEVERITY_MARK = { 'render-killer': '[!]', 'silent-failure': '[~]', quality: '[.]' };

function renderRow(r) {
  switch (r.domain) {
    case 'component': {
      const rate = r.styleBlockRate === null ? 'unobserved' : `${Math.round(r.styleBlockRate * 100)}% styled`;
      const seen = r.instances ? `${r.instances} instances, ${rate}` : 'no instances observed';
      const ver = r.versionsSeen && Object.keys(r.versionsSeen).length
        ? ` versions seen: ${Object.entries(r.versionsSeen).map(([v, n]) => `${v}(${n})`).join(' ')}` : '';
      return `  ${r.id.padEnd(24)} ${r.group} · ${seen}${ver}\n      kb: ${r.kbFile}`;
    }
    case 'archetype':
      return `  ${r.id.padEnd(24)} seed: ${r.seed}\n      ${(r.description || '').slice(0, 110)}`;
    case 'block':
      return `  ${r.id.padEnd(24)} ${r.structure}${r.styleOverlay ? `\n      style: ${r.styleOverlay}` : ''}`;
    case 'theme':
      return `  ${r.id.padEnd(24)}${r.isDefault ? ' (default)' : ''} ${r.file}`;
    case 'rule':
      return `  ${SEVERITY_MARK[r.severity] || '   '} ${r.title}\n      ${r.then}\n      why: ${r.why}\n      src: ${r.source}`;
    case 'antipattern':
      return `  ${SEVERITY_MARK[r.severity] || '   '} ${r.title}\n      symptom: ${r.symptom}\n      cause:   ${r.cause}\n      fix:     ${r.fix}`;
    case 'pattern': {
      const kind = { anatomy: 'anatomy', principle: 'PRINCIPLE', grade: 'audit' }[r.kind] || r.kind;
      return `  [${kind}] ${r.title}  (${r.element})\n      ${r.spec}` +
        (r.recipe ? `\n      recipe: ${r.recipe}` : '') +
        (r.brandIndependent === false ? `\n      note: brand-dependent — resolve from the active token file` : '');
    }
    case 'recipe':
      return `  ${r.title}\n      ${r.shape}` +
        (r.gotchas?.length ? `\n${r.gotchas.map((g) => `      ! ${g}`).join('\n')}` : '') +
        (r.block ? `\n      block: ${r.block}` : '') +
        (r.styleOverlay ? `\n      overlay: ${r.styleOverlay}` : '') +
        (r.canonicalExample ? `\n      live: ${r.canonicalExample}` : '');
    case 'topic': case 'componentDoc':
      return `  ${r.id.padEnd(24)} read: ${(r.files || []).join(', ') || '-'}` +
        ((r.rules || []).length ? `\n      rule: ${r.rules[0]}` : '') +
        (r.handoff ? `\n      handoff: ${r.handoff}` : '');
    case 'symptom':
      return `  ${r.id.padEnd(24)} ${r.hint}\n      read: ${(r.files || []).join(', ')}`;
    default:
      return `  ${r.id}`;
  }
}

const DOMAIN_ORDER = ['rule', 'antipattern', 'symptom', 'archetype', 'pattern', 'recipe', 'block', 'component', 'componentDoc', 'topic', 'theme'];

function print(byDomain, header) {
  if (header) console.log(header);
  const ordered = DOMAIN_ORDER.filter((d) => byDomain.has(d));
  for (const d of ordered) {
    console.log(`\n== ${d} ==`);
    for (const h of byDomain.get(d)) console.log(renderRow(h.row));
  }
}

// --- mode: plan ------------------------------------------------------------
function collectTypes(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach((n) => collectTypes(n, out));
  if (typeof node.type === 'string' && typeof node.id === 'string' && node.id.length >= 8) out.add(node.type);
  for (const k of Object.keys(node)) collectTypes(node[k], out);
}

if (PLAN_FILE) {
  let markup = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8'));
  if (typeof markup.markup === 'string') markup = JSON.parse(markup.markup);
  const types = new Set();
  collectTypes(markup, types);
  const known = new Map(rows.filter((r) => r.domain === 'component').map((r) => [r.id, r]));
  const misses = [...types].filter((t) => !known.has(t));

  if (JSON_OUT) {
    console.log(JSON.stringify({
      types: [...types],
      unknown: misses,
      components: [...types].filter((t) => known.has(t)).map((t) => known.get(t)),
    }, null, 2));
  } else {
    console.log(`# plan: ${types.size} component types in ${PLAN_FILE}\n`);
    for (const t of [...types].sort()) {
      const c = known.get(t);
      console.log(c ? renderRow(c) : `  ${t.padEnd(24)} ** UNKNOWN — check assets/groups/index.json **`);
    }
    const all = search([...types].join(' '), { domains: ['rule', 'antipattern'], top: 6 });
    print(all, '\n# rules and antipatterns for these types');
  }
  process.exit(misses.length ? 1 : 0);
}

// --- mode: build (the reasoning pass) --------------------------------------
/** Keyword conditions that map a free-text request onto rule facets. */
const BUILDING_HINTS = {
  table: /\b(table|grid|worklist|register|spreadsheet)\b/i,
  datalist: /\b(list|cards?|feed|tiles?|gallery)\b/i,
  detail: /\b(detail|view page|record page|profile)\b/i,
  create: /\b(create|add|new |registration|capture)\b/i,
  edit: /\b(edit|update|modify|amend)\b/i,
  'anonymous-page': /\b(login|register|public|anonymous|otp|sign ?up)\b/i,
  dashboard: /\b(dashboard|kpis?|metrics|overview|analytics)\b/i,
  form: /\b(form|screen|page)\b/i,
};
const HAS_HINTS = {
  'required-inputs': /\b(required|mandatory|validation)\b/i,
  'action-buttons': /\b(button|save|submit|action|toolbar)\b/i,
  'flex-split': /\b(split|two[- ]column|rail|side[- ]by[- ]side|sidebar)\b/i,
  reflist: /\b(status|reference list|reflist|dropdown|lookup)\b/i,
  'child-table': /\b(child table|subtable|junction|related)\b/i,
  scripts: /\b(script|api|endpoint|http|custom logic)\b/i,
  'inline-edit': /\b(inline edit|editable table|edit in place)\b/i,
  bindings: /\b(entity|bind|property|field|model)\b/i,
  styling: /\b(style|styling|theme|brand|look|design)\b/i,
  conditional: /\b(conditional|depends on|show when|hide when)\b/i,
  navigate: /\b(navigate|link to|go to|redirect)\b/i,
};

if (BUILD_REQ) {
  const building = Object.entries(BUILDING_HINTS).filter(([, re]) => re.test(BUILD_REQ)).map(([k]) => k);
  const has = Object.entries(HAS_HINTS).filter(([, re]) => re.test(BUILD_REQ)).map(([k]) => k);
  // 'form' as a DETECTED facet is meaningful; 'form' as a fallback is not, and must
  // not force an archetype regex over a better text match.
  const buildingDefaulted = !building.length;
  if (buildingDefaulted) building.push('form');

  const matchesFacets = (r) => {
    if (!r.when) return false;
    const wb = r.when.building || [], wh = r.when.has || [];
    const buildingOk = !wb.length || wb.some((b) => building.includes(b));
    const hasOk = !wh.length || wh.some((h) => has.includes(h));
    return buildingOk && hasOk;
  };

  const rules = rows.filter((r) => r.domain === 'rule' && appliesToGeneration(r) && matchesFacets(r));
  const sev = { 'render-killer': 0, 'silent-failure': 1, quality: 2 };
  rules.sort((a, b) => (sev[a.severity] ?? 3) - (sev[b.severity] ?? 3));

  const hits = search(BUILD_REQ, { domains: ['archetype', 'block', 'theme', 'antipattern'], top: 4 });

  /** Text scoring alone picks the wrong seed for "a table ... with an add button" —
   *  "add" out-scores the primary intent. The dominant building facet decides the
   *  archetype; text scoring only breaks ties within it. */
  const FACET_PRIORITY = ['table', 'datalist', 'detail', 'dashboard', 'anonymous-page', 'create', 'edit', 'form'];
  const FACET_ARCHETYPES = {
    table: /table|worklist|queue|register|stat-cards/,
    datalist: /list|stat-cards/,
    detail: /detail/,
    create: /add-form|create/,
    edit: /add-form|detail/,
    'anonymous-page': /auth|login/,
    dashboard: /dashboard|stat-cards/,
    form: /add-form|detail/,
  };
  const dominant = buildingDefaulted ? null : FACET_PRIORITY.find((f) => building.includes(f));
  const archetypeHits = hits.get('archetype') || [];
  const facetRe = dominant && FACET_ARCHETYPES[dominant];
  const preferred = facetRe
    ? (archetypeHits.find((h) => facetRe.test(h.row.id))?.row
      || rows.find((r) => r.domain === 'archetype' && facetRe.test(r.id)))
    : null;
  // Only fall back to the top text hit when no facet was detected. A facet with
  // no matching seed must report the miss, not hand over an unrelated archetype.
  const archetype = preferred || (facetRe ? null : archetypeHits[0]?.row) || null;
  const archetypeMiss = !!(facetRe && !preferred);

  const blocks = (hits.get('block') || []).map((h) => h.row);
  const theme = rows.find((r) => r.domain === 'theme' && r.isDefault);

  // Appearance: the measured house-style anatomy for the elements in play, plus
  // the v7 recipes that build them. Facets select elements; global principles
  // always apply.
  const FACET_ELEMENTS = {
    table: ['datatable'], datalist: ['datalist'], detail: ['detail', 'tabs'],
    create: ['form'], edit: ['form'], form: ['form'],
    'anonymous-page': ['form'], dashboard: ['card'],
  };
  const elements = new Set(building.flatMap((b) => FACET_ELEMENTS[b] || []));
  if (has.includes('action-buttons')) elements.add('button');
  if (has.includes('reflist')) elements.add('refListStatus');
  if (has.includes('flex-split')) elements.add('container');
  // 'card' only where cards are the primary surface — a table lives in a card but
  // table-container already specs that, and pulling in the full card family drags
  // KPI/stat anatomy into every table request.
  if (['dashboard', 'datalist', 'detail'].some((b) => building.includes(b))) elements.add('card');
  elements.add('page');

  const patterns = rows.filter((r) => r.domain === 'pattern'
    && (elements.has(r.element) || r.element === 'global'));
  const anatomy = patterns.filter((p) => p.kind === 'anatomy' && p.element !== 'global');
  const principles = patterns.filter((p) => p.kind === 'principle');
  const recipeIds = new Set(anatomy.map((p) => p.recipe).filter(Boolean));
  const recipes = rows.filter((r) => r.domain === 'recipe'
    && (recipeIds.has(r.id) || (r.appliesTo || []).some((a) => elements.has(a))));

  if (JSON_OUT) {
    console.log(JSON.stringify({
      request: BUILD_REQ, generation: GENERATION, facets: { building, has },
      archetype, blocks, theme, rules, anatomy, principles, recipes,
      antipatterns: (hits.get('antipattern') || []).map((h) => h.row),
    }, null, 2));
    process.exit(0);
  }

  console.log(`# build spec\n`);
  console.log(`request     ${BUILD_REQ}`);
  console.log(`generation  ${GENERATION || '(not specified — resolve before styling)'}`);
  console.log(`building    ${building.join(', ')}`);
  console.log(`has         ${has.join(', ') || '(none detected)'}`);
  console.log(`\nseed        ${archetype ? `${archetype.id} -> ${archetype.seed}` : `(no seed for '${dominant}' — compose from blocks)`}`);
  if (blocks.length) console.log(`blocks      ${blocks.map((b) => b.id).join(', ')}`);
  console.log(`theme       ${theme ? `${theme.id} -> ${theme.file}` : '(none)'}`);

  const byS = (s) => rules.filter((r) => r.severity === s);
  for (const [label, s] of [['MUST — render-killers', 'render-killer'], ['MUST — silent failures', 'silent-failure'], ['SHOULD — quality', 'quality']]) {
    const list = byS(s);
    if (!list.length) continue;
    console.log(`\n== ${label} (${list.length}) ==`);
    for (const r of list) console.log(`  - ${r.title}\n      ${r.then}`);
  }

  if (anatomy.length) {
    console.log(`\n== LOOK — measured anatomy (${anatomy.length}) ==`);
    const byElement = new Map();
    for (const p of anatomy) {
      if (!byElement.has(p.element)) byElement.set(p.element, []);
      byElement.get(p.element).push(p);
    }
    for (const [el, list] of byElement) {
      console.log(`\n  [${el}]`);
      for (const p of list) console.log(`    ${p.title}\n      ${p.spec}`);
    }
  }
  if (recipes.length) {
    console.log(`\n== v7 recipes (${recipes.length}) ==`);
    for (const r of recipes) {
      console.log(`  - ${r.id}${r.block ? `  [block: ${r.block}]` : ''}`);
      if (r.gotchas?.length) console.log(`      ! ${r.gotchas[0]}`);
    }
    console.log(`  full shapes: search.mjs --domain recipe <name>`);
  }
  if (principles.length) {
    console.log(`\n== house style principles (${principles.length}) ==`);
    for (const p of principles) console.log(`  - ${p.title}`);
  }

  const aps = (hits.get('antipattern') || []).map((h) => h.row);
  if (aps.length) {
    console.log(`\n== watch for ==`);
    for (const a of aps) console.log(`  - ${a.title}\n      ${a.symptom}`);
  }
  console.log(`\n(${rules.length} rules, ${anatomy.length} anatomy specs, ${recipes.length} recipes apply.`);
  console.log(` Full text: search.mjs --domain rule,pattern,recipe <topic>)`);
  process.exit(0);
}

// --- mode: search ----------------------------------------------------------
const query = freeArgs.join(' ');
const byDomain = search(query);

if (JSON_OUT) {
  const out = {};
  for (const [d, hs] of byDomain) out[d] = hs.map((h) => ({ score: +h.s.toFixed(3), ...h.row }));
  console.log(JSON.stringify(out, null, 2));
} else if (!byDomain.size) {
  console.error(`no hits for: ${query}`);
  console.error('check assets/groups/index.json for an unknown component type, or widen the query.');
  process.exit(1);
} else {
  print(byDomain, `# search: ${query}`);
}
process.exit(byDomain.size ? 0 : 1);
