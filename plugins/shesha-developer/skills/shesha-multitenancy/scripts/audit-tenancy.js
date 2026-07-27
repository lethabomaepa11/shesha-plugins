#!/usr/bin/env node
/**
 * Phase 1 tenancy audit for the shesha-multitenancy skill.
 *
 * Produces the entity inventory a developer confirms before any backend change:
 *   - alreadyTenantAware   entities implementing IMayHaveTenant
 *   - financeExposed       entities referencing a framework type that CANNOT be made
 *                          tenant-aware (Account / FinancialAccount / Invoice) and so
 *                          needs endpoint lock-down instead
 *   - proposedTenantScoped / proposedShared   PROPOSALS ONLY, for the developer to confirm
 *
 * Static analysis only — it reads C# sources and never queries a running backend, because
 * Phase 1 must work before the first rebuild.
 *
 * Known limitations, stated rather than hidden:
 *   - Entities that exist only as configuration, with no C# class, are invisible.
 *   - One class per file is assumed (the Shesha convention). In a file declaring several
 *     classes, only the first is reported and the file's properties are attributed to it.
 *   - Whether an entity is tenant-scoped is often a BUSINESS decision with no signal in the
 *     entity's shape (a pricing tier owned per programme, say). The proposals cannot be
 *     correct in general and are not meant to be trusted without confirmation.
 *
 * Usage: node audit-tenancy.js --domain <path-to-Domain-project>/Domain [--json]
 */

const fs = require('fs');
const path = require('path');

/** Framework types with no TenantId that cannot be subclass-fixed. */
const FINANCE_TYPES = ['Account', 'FinancialAccount', 'Invoice'];

/** Types whose presence suggests the entity belongs to a tenant-owned aggregate. */
const OWNER_TYPES = ['Person', 'Organisation', 'Member', 'Business', 'Guest'];

/**
 * Reduce a C# type expression to the bare type name worth matching on:
 * strips nullability and unwraps a single generic argument (IList<TierBenefit> -> TierBenefit).
 */
function normaliseType(raw) {
  const noNullable = raw.replace(/\?/g, '').trim();
  const generic = noNullable.match(/^[\w.]+<(.+)>$/);
  return (generic ? generic[1] : noNullable).split('.').pop().trim();
}

/**
 * Parse a C# source file into an entity descriptor, or null if it declares no class
 * (enums, interfaces and reference-list files return null).
 */
function parseEntity(source, filePath) {
  const cls = source.match(/(?:^|\s)public\s+(?:abstract\s+|sealed\s+)?class\s+(\w+)\s*:\s*([^{]+)/);
  if (!cls) return null;

  const bases = cls[2].split(',').map(s => s.trim()).filter(Boolean);
  const propertyTypes = [...source.matchAll(/public\s+virtual\s+([\w.<>?]+)\s+\w+\s*\{\s*get;/g)]
    .map(m => normaliseType(m[1]));

  return {
    name: cls[1],
    filePath,
    baseType: bases[0],
    // Exact match — IMayHaveTenantLike must not count.
    implementsMayHaveTenant: bases.some(b => b === 'IMayHaveTenant'),
    propertyTypes,
  };
}

/** Group parsed entities into the four report buckets. */
function classify(entities) {
  const alreadyTenantAware = [];
  const financeExposed = [];
  const proposedTenantScoped = [];
  const proposedShared = [];

  for (const e of entities) {
    if (e.implementsMayHaveTenant) alreadyTenantAware.push(e.name);

    for (const t of e.propertyTypes) {
      if (FINANCE_TYPES.includes(t)) {
        financeExposed.push({ entity: e.name, property: t, type: t });
      }
    }

    // Already-tenant-aware entities need no proposal.
    if (e.implementsMayHaveTenant) continue;

    const owner = e.propertyTypes.find(t => OWNER_TYPES.includes(t));
    if (owner) proposedTenantScoped.push({ entity: e.name, reason: `references ${owner}` });
    else proposedShared.push({ entity: e.name, reason: 'no owner reference found' });
  }

  return { alreadyTenantAware, financeExposed, proposedTenantScoped, proposedShared };
}

/** Walk a directory tree and parse every .cs file that declares a class. */
function collectEntities(domainPath) {
  const out = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith('.cs')) {
        const e = parseEntity(fs.readFileSync(p, 'utf8'), p);
        if (e) out.push(e);
      }
    }
  })(domainPath);
  return out;
}

module.exports = { parseEntity, classify, collectEntities, normaliseType, FINANCE_TYPES, OWNER_TYPES };

if (require.main === module) {
  const i = process.argv.indexOf('--domain');
  if (i === -1 || !process.argv[i + 1]) {
    console.error('usage: node audit-tenancy.js --domain <path-to-Domain-project>/Domain [--json]');
    process.exit(2);
  }

  const result = classify(collectEntities(process.argv[i + 1]));

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }

  console.log(`already tenant-aware (${result.alreadyTenantAware.length}): ${result.alreadyTenantAware.join(', ') || 'none'}`);

  console.log(`\nfinance-exposed (${result.financeExposed.length}) — need endpoint lock-down, CANNOT be made tenant-aware:`);
  for (const f of result.financeExposed) console.log(`  ${f.entity}.${f.property}`);

  console.log(`\nproposed tenant-scoped (${result.proposedTenantScoped.length}) — CONFIRM WITH DEVELOPER:`);
  for (const p of result.proposedTenantScoped) console.log(`  ${p.entity} (${p.reason})`);

  console.log(`\nproposed shared (${result.proposedShared.length}) — CONFIRM WITH DEVELOPER:`);
  for (const p of result.proposedShared) console.log(`  ${p.entity} (${p.reason})`);

  console.log('\nThe two proposal lists are heuristics. Tenant-scoping is frequently a business');
  console.log('decision with no signal in the entity shape — confirm every line before Phase 3.');
}
