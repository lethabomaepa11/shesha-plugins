// Clone a form's markup into a new form: re-stamp EVERY component id (preserving parentId
// integrity) and optionally apply ordered string replacements for relabel / re-theme.
//
//   node clone-form.mjs <seed.json> <out.json> [replacements.json]
//
// replacements.json: [["find","replace"], ...] applied IN ORDER to the serialized markup.
// Order matters — put longer/more specific strings first so a short one cannot corrupt them.
//
// Why re-stamp: two forms sharing component ids is the classic clone defect. Ids stay unique
// per form; parentId references are rewritten through the same map so the tree survives.
//
// CAUTION (measured): cloning carries the source's DEFECTS along with its structure. Cloned
// hand-built tables and chips reproduced their alignment and blob bugs across a whole set.
// For a polished result, prefer composing from scripts/factories.mjs; clone for a fast first
// pass or when the source is known-good.

import fs from 'fs';
import crypto from 'crypto';

const [, , seedPath, outPath, replPath] = process.argv;
if (!seedPath || !outPath) {
  console.error('usage: node clone-form.mjs <seed.json> <out.json> [replacements.json]');
  process.exit(2);
}

let seed = JSON.parse(fs.readFileSync(seedPath, 'utf8').replace(/^﻿/, ''));
// Accept a raw form, a golden-style wrapper, or a GetJson envelope.
if (typeof seed.markup === 'string') seed = JSON.parse(seed.markup);
else if (seed.markup && typeof seed.markup === 'object') seed = seed.markup;
if (seed.result) seed = typeof seed.result.markup === 'string' ? JSON.parse(seed.result.markup) : seed.result;
if (!Array.isArray(seed.components)) { console.error('FAIL no components[] found in seed'); process.exit(1); }

// Walk every id-bearing node, including card header/content slots (which carry their own ids).
const idMap = new Map();
function collect(list) {
  for (const c of list || []) {
    if (!c || typeof c !== 'object') continue;
    if (c.id) idMap.set(c.id, crypto.randomUUID());
    if (c.content?.id) idMap.set(c.content.id, crypto.randomUUID());
    if (c.header?.id) idMap.set(c.header.id, crypto.randomUUID());
    collect(c.components);
    collect(c.content?.components);
    collect(c.header?.components);
    if (Array.isArray(c.items)) collectItems(c.items);
  }
}
function collectItems(items) {
  for (const it of items || []) {
    if (!it || typeof it !== 'object') continue;
    if (it.id) idMap.set(it.id, crypto.randomUUID());
    collectItems(it.childItems);
    collect(it.components);
  }
}
collect(seed.components);

function rewrite(list) {
  for (const c of list || []) {
    if (!c || typeof c !== 'object') continue;
    if (c.id && idMap.has(c.id)) c.id = idMap.get(c.id);
    if (c.parentId && idMap.has(c.parentId)) c.parentId = idMap.get(c.parentId);
    if (c.content?.id && idMap.has(c.content.id)) c.content.id = idMap.get(c.content.id);
    if (c.header?.id && idMap.has(c.header.id)) c.header.id = idMap.get(c.header.id);
    rewrite(c.components);
    rewrite(c.content?.components);
    rewrite(c.header?.components);
    if (Array.isArray(c.items)) rewriteItems(c.items);
  }
}
function rewriteItems(items) {
  for (const it of items || []) {
    if (!it || typeof it !== 'object') continue;
    if (it.id && idMap.has(it.id)) it.id = idMap.get(it.id);
    rewriteItems(it.childItems);
    rewrite(it.components);
  }
}
rewrite(seed.components);

let markup = JSON.stringify(seed, null, 2);

const applied = [];
if (replPath) {
  const repls = JSON.parse(fs.readFileSync(replPath, 'utf8').replace(/^﻿/, ''));
  for (const [find, rep] of repls) {
    const before = markup;
    markup = markup.split(find).join(rep);
    applied.push(`${find} -> ${rep} (${before === markup ? 'NO MATCH' : 'ok'})`);
  }
}

// Refuse to emit a clone that still shares ids with its source.
const out = JSON.parse(markup);
const outIds = [];
(function w(l) { for (const c of l || []) { if (c?.id) outIds.push(c.id); w(c.components); w(c.content?.components); w(c.header?.components); } })(out.components);
const shared = outIds.filter((i) => idMap.has(i));
if (shared.length) { console.error('FAIL clone still shares ids with the seed:', shared.slice(0, 3).join(', ')); process.exit(1); }

fs.writeFileSync(outPath, markup);
console.log(`CLONED ${seedPath.split(/[\\/]/).pop()} -> ${outPath.split(/[\\/]/).pop()}  re-stamped ${idMap.size} ids`);
for (const a of applied) console.log('  repl: ' + a);
if (applied.some((a) => a.includes('NO MATCH'))) console.log('  WARNING: a replacement matched nothing — check the string, the relabel may be incomplete.');
