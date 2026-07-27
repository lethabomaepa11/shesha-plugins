#!/usr/bin/env node
/**
 * lookup.js — DEPRECATED shim. Forwards to scripts/search.mjs.
 *
 * The retrieval router moved from exact-key matching over references/_lookup.json
 * to scored multi-domain search over the compiled data layer (data/*.jsonl).
 * search.mjs indexes everything _lookup.json held — topics, symptoms, component
 * docs — plus components, archetypes, blocks, themes, rules and antipatterns, and
 * it matches on a described problem rather than an exact key.
 *
 * Use scripts/search.mjs directly. This shim exists so existing invocations,
 * hooks and prompts keep working.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(__dirname, 'search.mjs');

console.error('[lookup.js is deprecated — use: node scripts/search.mjs]');

const r = spawnSync(process.execPath, [target, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
