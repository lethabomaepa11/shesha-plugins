#!/usr/bin/env node
/**
 * build-data.mjs — compile the searchable data layer from the skill's assets.
 *
 * The knowledge in this skill lives in three places: source-derived component
 * contracts (assets/components-kb), vetted markup (assets/{golden,blocks,examples}),
 * and prose (references/*.md). Prose is not queryable, so retrieval used to depend
 * on remembering which file to open.
 *
 * This script flattens the machine-readable parts into one indexed corpus that
 * scripts/search.mjs scores. Hand-authored domains (rules, antipatterns) are NOT
 * generated — they are maintained by hand and merely validated here.
 *
 * Every row carries: { domain, id, title, text, ...domain-specific fields }
 * `text` is the BM25 index field. Everything else is payload.
 *
 * Usage:  node scripts/build-data.mjs [--out data] [--quiet]
 * Re-run after: regenerating the component KB, running enrich-kb.mjs, or adding
 * golden forms / blocks / themes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SKILLS = path.resolve(ROOT, '..');
const DS = path.join(SKILLS, 'shesha-design-system');

const argv = process.argv.slice(2);
const OUT = path.resolve(ROOT, argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : 'data');
const QUIET = argv.includes('--quiet');
const log = (...a) => !QUIET && console.log(...a);

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => fs.existsSync(p);
const lsJson = (d) => (exists(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.json') && !f.startsWith('_')) : []);

fs.mkdirSync(OUT, { recursive: true });

const writeJsonl = (name, rows) => {
  fs.writeFileSync(path.join(OUT, name), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  log(`  ${name.padEnd(20)} ${String(rows.length).padStart(4)} rows`);
};

log('building data layer ->', path.relative(ROOT, OUT));

// --- components ------------------------------------------------------------
const KB = path.join(ROOT, 'assets/components-kb');
const groups = exists(path.join(ROOT, 'assets/groups/index.json'))
  ? readJson(path.join(ROOT, 'assets/groups/index.json')).components || {}
  : {};

const components = lsJson(KB).map((f) => {
  const j = readJson(path.join(KB, f));
  const declared = [...new Set([
    ...(j.settingsFields || []).map((x) => x.path),
    ...(j.settingsProps?.ownProps || []),
  ])];
  const o = j.observed;
  return {
    domain: 'component',
    id: j.type,
    title: j.name || j.type,
    group: groups[j.type] || 'ungrouped',
    isInput: !!j.isInput,
    version: j.version ?? null,
    settingsMechanism: j.settingsForm?.mechanism ?? null,
    parseQuality: j.settingsForm?.parseQuality ?? null,
    declaredProps: declared,
    // observation beats the source-derived boolean — see enrich-kb.mjs
    styleBlockRate: o?.styleBlockRate ?? null,
    instances: o?.instances ?? 0,
    stableDefaults: o?.stableDefaults ?? {},
    versionsSeen: o?.versionsSeen ?? {},
    kbFile: `assets/components-kb/${f}`,
    text: [j.type, j.name, groups[j.type], j.isInput ? 'input field' : 'display', ...declared].filter(Boolean).join(' '),
  };
});
writeJsonl('components.jsonl', components);

// --- archetypes (golden forms) ---------------------------------------------
const goldenIdx = path.join(ROOT, 'assets/golden/_index.json');
const archetypes = exists(goldenIdx)
  ? (readJson(goldenIdx).forms || []).map((g) => ({
      domain: 'archetype',
      id: g.archetype,
      title: g.archetype,
      provenance: 'golden',
      seed: `assets/golden/${g.file}`,
      originalName: g.originalName,
      entityTypes: g.entityTypes || [],
      componentTypes: (g.componentTypes || []).filter((t) => /^[a-z]/.test(t)),
      description: g.description || '',
      text: [g.archetype, g.originalName, g.description, ...(g.componentTypes || [])].filter(Boolean).join(' '),
    }))
  : [];

// assets/patterns/ holds seeds golden/_index.json does not cover (auth-login,
// dashboard). Without these, an anonymous-page request has no seed to match.
const patternDir = path.join(ROOT, 'assets/patterns');
for (const f of lsJson(patternDir)) {
  const id = f.replace(/\.json$/, '');
  const types = new Set();
  try {
    const j = readJson(path.join(patternDir, f));
    (function collect(n) {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(collect);
      if (typeof n.type === 'string' && typeof n.id === 'string' && n.id.length >= 8) types.add(n.type);
      for (const k of Object.keys(n)) collect(n[k]);
    })(j);
  } catch { /* indexed by name even if unparseable */ }
  archetypes.push({
    domain: 'archetype', id, title: id, provenance: 'pattern',
    seed: `assets/patterns/${f}`, originalName: id, entityTypes: [],
    componentTypes: [...types].sort(),
    description: `${id} pattern seed`,
    text: [id, id.replace(/-/g, ' '), 'pattern seed', ...types].join(' '),
  });
}
writeJsonl('archetypes.jsonl', archetypes);

// --- blocks (structure + paired style overlay) -----------------------------
const blockDir = path.join(ROOT, 'assets/blocks');
const styleDir = path.join(DS, 'assets/block-styles');
const blocks = fs.existsSync(blockDir)
  ? fs.readdirSync(blockDir).filter((f) => f.endsWith('.block.json')).map((f) => {
      const j = readJson(path.join(blockDir, f));
      const name = j.$block || f.replace('.block.json', '');
      const overlay = j.$styleOverlay ? `${j.$styleOverlay}.style.json` : null;
      return {
        domain: 'block',
        id: name,
        title: name,
        archetype: j.$archetype || null,
        structure: `assets/blocks/${f}`,
        styleOverlay: overlay && exists(path.join(styleDir, overlay))
          ? `../shesha-design-system/assets/block-styles/${overlay}` : null,
        slots: Object.keys(j.$slots || {}),
        bindings: (j.$bindings || []).map((b) => b.path),
        text: [name, j.$archetype, ...Object.keys(j.$slots || {}), ...(j.$bindings || []).map((b) => b.fill || '')]
          .filter(Boolean).join(' '),
      };
    })
  : [];
writeJsonl('blocks.jsonl', blocks);

// --- themes ----------------------------------------------------------------
const themeDir = path.join(DS, 'assets/themes');
const themes = lsJson(themeDir).map((f) => {
  const j = readJson(path.join(themeDir, f));
  return {
    domain: 'theme',
    id: j.$brand || f.replace('.tokens.json', ''),
    title: j.$brand || f.replace('.tokens.json', ''),
    description: j.$description || '',
    source: j.$source || '',
    file: `../shesha-design-system/assets/themes/${f}`,
    statuses: Object.keys(j.statusLifecycle || {}),
    isDefault: (j.$brand || '').toLowerCase() === 'shesha',
    text: [j.$brand, j.$description, j.$source, ...Object.keys(j.statusLifecycle || {})].filter(Boolean).join(' '),
  };
});
writeJsonl('themes.jsonl', themes);

// --- topics + symptoms (doc routing, from the existing lookup index) -------
const lookupPath = path.join(ROOT, 'references/_lookup.json');
const topics = [];
if (exists(lookupPath)) {
  const L = readJson(lookupPath);
  for (const [k, v] of Object.entries(L.topics || {})) {
    topics.push({
      domain: 'topic', id: k, title: k,
      files: v.files || [], assets: v.assets || [], scripts: v.scripts || [],
      rules: v.rules || [], handoff: v.handoff || null,
      text: [k, ...(v.rules || []), ...(v.files || [])].join(' '),
    });
  }
  for (const [k, v] of Object.entries(L.symptoms || {})) {
    topics.push({
      domain: 'symptom', id: k, title: k,
      files: v.files || [], hint: v.hint || '',
      text: [k, v.hint, ...(v.files || [])].filter(Boolean).join(' '),
    });
  }
  for (const [k, v] of Object.entries(L.componentTypes || {})) {
    topics.push({
      domain: 'componentDoc', id: k, title: k,
      files: v.files || [], assets: v.assets || [], rules: v.rules || [],
      text: [k, ...(v.rules || []), ...(v.files || [])].join(' '),
    });
  }
}
writeJsonl('topics.jsonl', topics);

// --- hand-authored domains: validate, never generate -----------------------
for (const hand of ['rules.jsonl', 'antipatterns.jsonl', 'patterns.jsonl', 'recipes.jsonl']) {
  const p = path.join(OUT, hand);
  if (!exists(p)) { log(`  ${hand.padEnd(20)}    - MISSING (hand-authored, create it)`); continue; }
  const lines = fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim());
  let bad = 0;
  lines.forEach((l, i) => {
    try {
      const r = JSON.parse(l);
      if (!r.id || !r.text) { console.error(`  !! ${hand}:${i + 1} missing id/text`); bad++; }
    } catch { console.error(`  !! ${hand}:${i + 1} invalid JSON`); bad++; }
  });
  log(`  ${hand.padEnd(20)} ${String(lines.length).padStart(4)} rows${bad ? ` (${bad} INVALID)` : ''}`);
}

// --- manifest --------------------------------------------------------------
const manifest = {
  generatedAt: new Date().toISOString(),
  generatedBy: 'scripts/build-data.mjs',
  kbMeta: exists(path.join(KB, '_meta.json')) ? readJson(path.join(KB, '_meta.json')) : null,
  observedMeta: exists(path.join(KB, '_observed-meta.json')) ? readJson(path.join(KB, '_observed-meta.json')) : null,
  counts: {
    components: components.length, archetypes: archetypes.length,
    blocks: blocks.length, themes: themes.length, topics: topics.length,
  },
};
fs.writeFileSync(path.join(OUT, '_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
log('  _manifest.json');
