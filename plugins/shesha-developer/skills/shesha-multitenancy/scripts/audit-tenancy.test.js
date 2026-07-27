const { test } = require('node:test');
const assert = require('node:assert');
const { parseEntity, classify, FINANCE_TYPES } = require('./audit-tenancy');

test('parseEntity detects IMayHaveTenant', () => {
  const src = `
    public class Membership : FullAuditedEntity<Guid>, IMayHaveTenant
    {
        public virtual int? TenantId { get; set; }
        public virtual FinancialAccount FinancialAccount { get; set; }
    }`;
  const e = parseEntity(src, 'Membership.cs');
  assert.strictEqual(e.name, 'Membership');
  assert.strictEqual(e.implementsMayHaveTenant, true);
  assert.ok(e.propertyTypes.includes('FinancialAccount'));
});

test('parseEntity returns implementsMayHaveTenant false when absent', () => {
  const src = `public class Venue : FullAuditedEntity<Guid> { public virtual string Name { get; set; } }`;
  assert.strictEqual(parseEntity(src, 'Venue.cs').implementsMayHaveTenant, false);
});

test('parseEntity ignores enums and interfaces', () => {
  assert.strictEqual(parseEntity(`public enum RefListGuestType : long { Vip = 1 }`, 'x.cs'), null);
  assert.strictEqual(parseEntity(`public interface IThing { }`, 'y.cs'), null);
});

test('parseEntity does not mistake IMayHaveTenantSomething for IMayHaveTenant', () => {
  const src = `public class Odd : FullAuditedEntity<Guid>, IMayHaveTenantLike { }`;
  assert.strictEqual(parseEntity(src, 'Odd.cs').implementsMayHaveTenant, false);
});

test('classify separates tenant-aware from finance-exposed', () => {
  const entities = [
    { name: 'Membership', implementsMayHaveTenant: true, propertyTypes: ['FinancialAccount'] },
    { name: 'Venue', implementsMayHaveTenant: false, propertyTypes: ['Address'] },
  ];
  const r = classify(entities);
  assert.deepStrictEqual(r.alreadyTenantAware, ['Membership']);
  assert.strictEqual(r.financeExposed.length, 1);
  assert.strictEqual(r.financeExposed[0].entity, 'Membership');
  assert.strictEqual(r.financeExposed[0].type, 'FinancialAccount');
});

test('classify proposes tenant-scoped when an owner reference exists', () => {
  const r = classify([
    { name: 'Booking', implementsMayHaveTenant: false, propertyTypes: ['Person', 'DateTime'] },
    { name: 'Lookup', implementsMayHaveTenant: false, propertyTypes: ['string'] },
  ]);
  assert.deepStrictEqual(r.proposedTenantScoped.map(p => p.entity), ['Booking']);
  assert.deepStrictEqual(r.proposedShared.map(p => p.entity), ['Lookup']);
});

test('classify does not re-propose entities that are already tenant-aware', () => {
  const r = classify([{ name: 'Tier', implementsMayHaveTenant: true, propertyTypes: ['Person'] }]);
  assert.deepStrictEqual(r.proposedTenantScoped, []);
  assert.deepStrictEqual(r.proposedShared, []);
});

test('FINANCE_TYPES covers the three un-fixable framework types', () => {
  assert.deepStrictEqual([...FINANCE_TYPES].sort(), ['Account', 'FinancialAccount', 'Invoice']);
});
