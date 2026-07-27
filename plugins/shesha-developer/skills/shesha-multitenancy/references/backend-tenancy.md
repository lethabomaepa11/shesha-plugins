# Backend tenancy — Phases 2 and 3

Enabling multitenancy, provisioning tenants, and making domain entities tenant-aware.
Framework behaviour behind these steps is in `feasibility-and-traps.md`; migration and entity
mechanics belong to `shesha-developer:domain-model` and are not restated here.

## Phase 2 — enable multitenancy

Set it **in code**, in the web-core module's `PreInitialize`:

```csharp
public override void PreInitialize()
{
    Configuration.MultiTenancy.IsEnabled = true;
    // ...
}
```

An `appsettings.json` key such as `MultiTenancy:IsEnabled` may already exist in the project
template. It is **not** read by this path — a flag-gated version was tried and replaced with
the hardcoded assignment. Setting only the appsettings key leaves multitenancy off, silently.

Reference implementation: `MembershipManagementWebCoreModule.cs`, around line 71.

### Provision the tenants

`Tenant/Create` cannot be used — see `feasibility-and-traps.md` § Tenant provisioning for
both blockers and their exact call chains. Provision with `TenantManager.CreateAsync`:

```csharp
await _tenantManager.CreateAsync(new Tenant("pcf", "PCF") { IsActive = true });
```

Land this as a migration so new environments get the tenants on first boot. Reference:
migration `M20260625095543`.

Two rules that matter more than they look:

- **`TenancyName` MUST equal the frontend brand key.** This is the join between the
  adminportal brand plugin and the backend tenant registry; Phase 6's resolution chain is
  brand key → `IsTenantAvailable` → tenant id. If they differ, resolution silently returns
  "unavailable" and every tenant session falls back to host.
- **Create tenants with a null `ConnectionString`**, so
  `DbPerTenantConnectionStringResolver` falls back to the Default connection and all tenants
  share one database.

Seed your own roles and per-tenant admin afterwards — `TenantManager.CreateAsync`
deliberately skips `CreateStaticRoles`, which is what makes it safe.

### Resolve tenants by name, never by id

Tenant ids are **environment-specific identity values**. On the reference implementation
`pcf` is 3 and `pbf` is 4, but those numbers are facts about one database, not about the
system. Every lookup — backend, frontend, migration, test fixture — must resolve by
`TenancyName`. **Never hardcode a tenant id.**

### Phase 2 gate

`AbpTenants` contains the expected rows, each with a null `ConnectionString`, and host reads
still work. Exact commands in `verification.md`.

### Phase 2 rollback

Set `IsEnabled = false` and delete the tenant rows. Nothing else has changed yet, which is
precisely why provisioning is its own phase.

## Phase 3 — make entities tenant-aware

For every entity the Phase 1 audit and the developer **agreed** is tenant-scoped:

```csharp
public class Application : FullAuditedEntity<Guid>, IMayHaveTenant
{
    public virtual int? TenantId { get; set; }
    // ...
}
```

Use `IMayHaveTenant`. Never `IMustHaveTenant` — see `feasibility-and-traps.md` for why it
breaks host seeding, backfill, super-admin and background jobs.

Add the columns and indexes in **one** migration covering all the entities, rather than one
migration per entity — it is a single logical change and a single rollback. Invoke
`shesha-developer:domain-model` for the migration; it owns timestamp format, naming and the
FK helpers. Reference: migration `M20260625103107`.

### Do not skip the finance lock-down

Phase 3 is also where the finance exposure is closed, because from here on the *rest* of the
model is filtered and finance is conspicuously not. Use `shesha-utils:harden-permissions` to
restrict the raw `Account`, `FinancialAccount` and `Invoice` endpoints to host / super-admin.
The audit script lists the exposed navigation properties for your repo.

Leaving this until "later" means shipping a system where every other read is isolated and the
money is not.

### Phase 3 gate — the isolation proof

This is the most important gate in the migration, because it is the first evidence that
tenancy actually works rather than merely compiling:

- a tenant session's row count for a tenant-scoped entity is strictly lower than the host's,
  and contains none of another tenant's rows;
- the host still reads (it will read everything once Phase 7 lands; before that it reads
  host-owned rows).

Exact commands in `verification.md`.

### Phase 3 rollback

Revert the interface and property changes. A nullable `TenantId` column left behind is inert
— it is read by nothing once `IMayHaveTenant` is gone — so the migration does not have to be
reversed to restore working behaviour.

## What Phase 3 does not do

Entities are now *filtered on read*, but nothing *writes* the tenant yet: an insert made in a
tenant session still lands with a null TenantId unless the caller stamps it. That gap is
Phase 4's job (`host-and-sharing.md`). Do not stop after Phase 3 — a filtered-read,
unstamped-write system loses data into host on every create.
