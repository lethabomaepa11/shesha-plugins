# Feasibility and traps

Framework behaviour that decides the design. Verified against Shesha 0.45.1 with
Abp/Abp.ZeroCore 9.0.0, by reflection over the pinned assemblies plus live testing against a
running backend. Other phases cite this file rather than restating it.

## Person, Organisation and User are already tenant-aware

`Person`, `Organisation` and the login `AbpUser` **already** implement
`Abp.Domain.Entities.IMayHaveTenant` with a nullable `int? TenantId`, declared on
`FullPowerEntity`, `OrganisationBase` and `AbpUserBase` respectively.

TPH subclasses inherit it automatically — `Member : Person`, `Guest : Person`,
`Business : Organisation` need no change and no framework edit.

> **A correction worth stating explicitly.** An early reading of this framework concluded the
> opposite: that `Person` and `Organisation` were not tenant-aware and that single-database
> multitenancy was therefore unsupported. That was wrong, and it nearly caused a two-database
> design. Binary reflection over the pinned DLLs disproved it. If you find yourself
> concluding tenancy is impossible here, check the base classes before redesigning.

## Single-database runtime filtering works

`Shesha.NHibernate`'s `Conventions` attaches ABP's `MayHaveTenant` and `MustHaveTenant`
NHibernate filters to every `IMayHaveTenant` / `IMustHaveTenant` entity, keyed on the
TenantId column. `NhUnitOfWork.CheckAndSet*Tenant` binds `:tenantId` from
`AbpSession.TenantId` per request, and the filters are registered **enabled** by default in
ABP's kernel.

The `MayHaveTenant` filter SQL is:

```sql
(TenantId = :tenantId OR (TenantId IS NULL AND :tenantId IS NULL))
```

Read that carefully, because it drives a design decision: **a tenant session cannot see
host-owned (null) rows.** Data you want shared across tenants cannot simply be left at host
level — it becomes invisible to everyone except the host. Sharing requires disabling the
filter on read (see `host-and-sharing.md`).

All tenants can share the `Default` connection: `DbPerTenantConnectionStringResolver` falls
back to it when a tenant has no `ConnectionString` of its own. Create tenants with a **null**
connection string.

## Tenant provisioning is the one real blocker

Runtime filtering is fine. Provisioning is not — `TenantAppService.CreateAsync` fails two
distinct ways.

**Blocker 1.** `DbPerTenantConnectionStringResolver.GetDbmsType` throws
`NotSupportedException("Multitemancy is not supported")` for any non-null TenantId. (The
typo is the framework's; there is an in-code TODO to revisit it after an ABP update.) It
fires via `TenantAppService.CreateAsync → SheshaDbMigrator.CreateOrMigrateForTenant`.

**Blocker 2.** Passing `connectionString: null` gets past blocker 1, and then:

```
AbpRoleManager.CreateStaticRoles(tenantId)
  → role/permission audit (SheshaNHibernateInterceptor.OnCollectionRecreate
     → EntityHistoryHelper.AddAuditedAsManyToMany)
  → ModelConfigurationManager.GetCachedModelConfigurationOrNullAsync opens a NESTED UoW
  → NhUnitOfWork.CheckAndSetMustHaveTenant
  → AbpSession.GetTenantId() throws "Session.TenantId is null!"
```

**Workaround:** `TenantManager.CreateAsync(new Tenant(name, displayName) { IsActive = true })`
— validate and insert only, no static roles, verified safe — or a direct
`INSERT INTO AbpTenants`. Seed your own roles and admin per tenant afterwards.

Neither blocker affects runtime filtering. Do not conclude from them that tenancy is
unsupported.

## Write-side stamping

By default there is **no** auto-stamp of TenantId on insert in the NHibernate path:
`SheshaNHibernateInterceptor.OnSave` sets Id, CreationTime and CreatorUserId only.

The login `User` *is* stamped, because `UserManager.CreateUserAsync` explicitly sets
`TenantId = AbpSession.TenantId`. But the stock `UserManagementAppService.CreateAsync` does
**not** stamp the linked `Person`, so a Person persists with a null tenant unless something
intervenes.

> **This skill closes that gap in Phase 4.** After Phase 4 installs
> `TenantIdPreInsertListener`, inserts of `IMayHaveTenant` entities **are** stamped
> automatically from `AbpSession.TenantId`. Do not read the paragraph above and conclude you
> must hand-stamp every entity forever — you must hand-stamp only before Phase 4, and in
> code paths that run outside a tenant-scoped session (see below).

Where the session itself has no tenant, stamping still needs an explicit scope:
`IUnitOfWorkManager.Current.SetTenantId(tenantId)`.

## Finance entities cannot be made tenant-aware

Verified by reflection against Shesha.Enterprise 7.0.0-alpha1:

| Type | Table | Tenant-aware? |
|---|---|---|
| `Shesha.Domain.Account` | `Core_Accounts` | No |
| `Shesha.Enterprise.Domain.Accounts.FinancialAccount : Account` | — | No |
| `Shesha.Enterprise.Domain.Invoices.Invoice` | `entpr_Invoices` | No |

None implements `IMayHaveTenant` or carries a TenantId column — while sibling enterprise
entities (`Supplier`, `Employee`, `OrganisationUnit`) **do**. The asymmetry is deliberate
upstream, so treat it as a constraint, not a bug to patch. Subclassing cannot fix it: the
filter is keyed on a column that does not exist.

These therefore get **no** automatic tenant filter, which leaks across programmes via
navigation properties, raw `IRepository<>` queries, and the auto-generated CRUD and GraphQL
endpoints.

Isolate explicitly, in this order:

1. Lock the raw `Account` / `FinancialAccount` / `Invoice` endpoints to host / super-admin
   (use `shesha-utils:harden-permissions`).
2. Reach finance only through tenant-scoped owners.
3. Scope and stamp the service methods that create finance rows.

Typical leak paths to check — the audit script reports these for your repo:
`Membership.Account`, `Membership.FinancialAccount`, `AccountMember.Account`,
`Application.Invoice`, `EventAttendee.Invoice`.

## Use `IMayHaveTenant`, never `IMustHaveTenant`

`IMustHaveTenant` resolves the tenant through `AbpSession.GetTenantId()`, which **throws**
when the tenant is null. That breaks host-level seeding, the Phase 8 backfill, super-admin
access and every background job — all of which legitimately run without a tenant.

Enforce a non-null tenant with a create-time guard in your service layer instead.

## Existing code that silently breaks under tenancy

Audit for each of these before enabling multitenancy. None produces a compile error.

- **Handlers that open their own unit of work.** A handler calling `Begin()` inherits no
  tenant from the ambient session; it must `SetTenantId(...)` explicitly.
- **Raw SQL.** Hand-written `UPDATE` / `SELECT` bypasses the NHibernate filter entirely and
  needs an explicit `AND TenantId = :tenantId`.
- **Anonymous endpoints, login and OTP.** These run host/null by definition, so they must
  resolve the tenant themselves — from the request body, per Trap 1 in `SKILL.md`.
- **Notification senders using a host user id.** A sender identified by a host user is
  invisible to tenant sessions.
- **Hangfire and other background jobs.** They run host/null.
- **Username and email uniqueness is PER TENANT.** The same email can legitimately be two
  users in two tenants. Any code assuming global uniqueness of an email is now wrong.
- **Tenant assignment is effectively permanent.** ABP prescribes setting TenantId at
  creation and not changing it, and offers no supported move-between-tenants API. A person
  in two programmes is two identities — which is consistent with hiding identities between
  programmes, since the filter hides the other tenant's rows anyway.

## Tenant resolution

ABP's default contributor chain is: claims → domain/subdomain → header → cookie →
querystring. **The claim wins for any authenticated request**, which is Trap 1.

The header and cookie key is exactly **`Abp.TenantId`** (with a dot). Verified empirically by
reading back `session.tenantId` from `GET /AbpUserConfiguration/GetAll`: neither
`abp-tenantid` (hyphen) nor `__tenant` resolves on this build. Use `Abp.TenantId` exactly.
