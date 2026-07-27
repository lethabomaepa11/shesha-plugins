---
name: shesha-multitenancy
description: Converts a single-tenant Shesha application into a multi-tenant one — enables ABP multitenancy, provisions tenants around the broken Tenant/Create endpoint, makes domain entities tenant-aware with TenantId migrations, adds write-side tenant stamping and shared reference-list reads, replaces registration and login with backend-driven tenant-resolving endpoints, wires the adminportal brand plugin and Abp.TenantId header, adds a host-sees-all-tenants filter, and backfills existing single-tenant data. Use when the user asks to add multitenancy, multi-tenancy, tenants, tenant isolation, or per-brand/per-programme data separation to a Shesha app, or to wire a brand plugin to tenant resolution. Shesha 0.45.x with Abp 9.x only.
---

# Shesha Multitenancy

Converts a single-tenant Shesha app into a multi-tenant one: one database, one backend,
one frontend, with data filtered per tenant by the ORM.

This is a **gated migration**, not a set of edits. It touches authentication, every entity
read, and existing production rows. Each phase has a verification that must pass before the
next begins, and a rollback if it does not. Do not batch phases.

## Version gate

**Shesha 0.45.x with Abp/Abp.ZeroCore 9.x only.** Every finding here was verified against
those pinned assemblies by reflection plus live testing. Check the backend's package
versions before Phase 0 and **halt** on a mismatch — for 0.43-class backends use the
`shesha-developer-0-43` plugin instead.

## Read this first — four traps

Each of these produces work that *looks* correct and silently fails. They cost real time on
a completed migration; read all four before touching anything.

### Trap 1 — an authenticated request ignores the tenant header

ABP's tenant resolvers run **only when the caller is not logged in**. An authenticated
request takes its tenant from the **token claim** and ignores the `Abp.TenantId` header,
the cookie, and the querystring.

The Shesha frontend carries a persistent bearer token. So **frontend-only tenant injection
is inert** — header, cookie and localStorage all get overridden by the token, and
registration lands on host no matter what the frontend sends.

**Consequence, and the single most important structural decision in this skill:**
registration and login must be **backend-driven**, reading the tenant from the request
**body**. See `references/auth-under-tenancy.md`.

> **Failure signature to recognise:** "tenant A can log in but tenant B can't."
> On the migration this skill is drawn from, that was diagnosed as a backend asymmetry —
> and no asymmetry existed. The login matrix is symmetric: each member authenticates only
> with its own tenant. The real cause was a **stale token** on the dev host that had been
> used all session, defeating the brand header, while the other host had no token. Clearing
> the token made both behave identically. If you see this, suspect the token before you
> suspect the backend.

### Trap 2 — `Tenant/Create` is broken, twice over

`TenantAppService.CreateAsync` fails two different ways under multitenancy:

1. `DbPerTenantConnectionStringResolver.GetDbmsType` throws
   `NotSupportedException("Multitemancy is not supported")` for any non-null TenantId.
   (The typo is in the framework, not this document.)
2. Pass `connectionString: null` and you clear that, only to hit
   `AbpRoleManager.CreateStaticRoles(tenantId)` → role/permission audit →
   `ModelConfigurationManager` opens a nested unit of work →
   `NhUnitOfWork.CheckAndSetMustHaveTenant` → `AbpSession.GetTenantId()` throws
   `"Session.TenantId is null!"` because you are in host context.

**Provision with `TenantManager.CreateAsync(...)`** (validate and insert only, no static
roles) **or a direct `INSERT INTO AbpTenants`**, then seed roles and admin per tenant
yourself. See `references/backend-tenancy.md`.

### Trap 3 — `MayHaveTenant` hides host rows from tenants

The filter SQL is:

```sql
(TenantId = :tenantId OR (TenantId IS NULL AND :tenantId IS NULL))
```

A tenant session therefore **cannot see host-owned (null) rows**. "Shared data = just
leave it at host level" **does not work** — it makes the data invisible to every tenant.
Genuinely shared data needs the filter **disabled on read**, not a null TenantId. See
`references/host-and-sharing.md`.

### Trap 4 — finance types cannot be made tenant-aware

`Shesha.Domain.Account`, `Shesha.Enterprise.Domain.Accounts.FinancialAccount` and
`Shesha.Enterprise.Domain.Invoices.Invoice` implement no `IMayHaveTenant` and carry no
`TenantId` column — while sibling enterprise entities (Supplier, Employee,
OrganisationUnit) do. That asymmetry is deliberate upstream, so it is not an oversight to
patch, and subclassing cannot fix it.

Isolate them by **endpoint lock-down** (host / super-admin only) plus owner-scoped access
through tenant-aware owners. See `references/feasibility-and-traps.md`.

## Two rules that hold throughout

- **Use `IMayHaveTenant`, never `IMustHaveTenant`.** `IMustHaveTenant` resolves through
  `AbpSession.GetTenantId()`, which **throws** when the tenant is null — breaking host-level
  seeding, backfill, super-admin access and Hangfire jobs. Enforce non-null with a
  create-time guard instead.
- **Resolve tenants by name, never by hardcoded id.** Tenant ids are environment-specific.

## Phases

Run in order. Each gate must pass before the next phase starts.

| Phase | Change | Gate | Rollback | Reference |
|---|---|---|---|---|
| 0 | Preflight: version check, clean tree, DB backup, isolation trade-off accepted | All four confirmed in writing | n/a | this file |
| 1 | Audit and interview: inventory every entity, classify, confirm with the developer | Developer confirms the inventory, tenant names and brand→host map | n/a (read-only) | `scripts/audit-tenancy.js` |
| 2 | Enable multitenancy; provision tenants | `AbpTenants` rows exist with null connection strings; host reads still work | Flip flag false; delete tenant rows | `references/backend-tenancy.md` |
| 3 | `IMayHaveTenant` + `TenantId` migration; lock down finance endpoints | **Isolation proof** — a tenant session sees only its own rows; host still reads | Revert interface changes; nullable column is inert | `references/backend-tenancy.md` |
| 4 | Write-side stamping listener; shared reference-list reads | A new insert lands stamped; a tenant session's dropdowns are non-empty | Deregister both, independently | `references/host-and-sharing.md` |
| 5 | Backend-driven `Register` and `Authenticate` | Curl matrix passes **including the stale-host-token case** | Remove the service; stock endpoints untouched | `references/auth-under-tenancy.md` |
| 6 | Brand plugin, tenant resolver, header injection, login rewiring | Clean-context browser login succeeds per brand and lands on the right page | Restore exported form markup | `references/brand-plugin.md` |
| 7 | Host-sees-all-tenants filter | Host totals span all tenants; each member's totals stay isolated | Deregister the filter | `references/host-and-sharing.md` |
| 8 | Backfill existing single-tenant data | Row counts match; backup table populated; reversal proven | Run the reversal script | `references/data-backfill.md` |

Every gate command, with expected output, is collected in `references/verification.md`.

### Phase 0 in detail

Confirm and record all four before proceeding:

1. Backend is Shesha 0.45.x / Abp 9.x.
2. Git tree is clean, so a rollback is a revert rather than an archaeology exercise.
3. **A database backup has been taken.** Phase 8 mutates existing rows.
4. The developer explicitly accepts **logical** isolation — ORM-level filtering, one shared
   database — over physical separation. Two databases remain the fallback if compliance ever
   demands it; this skill does not implement that.

### Phase 1 in detail

Run the audit:

```bash
node scripts/audit-tenancy.js --domain <path-to-Domain-project>/Domain
```

It reports four groups: entities already tenant-aware, entities exposed to non-tenant-aware
finance types, and **proposals** for tenant-scoped versus shared.

The proposals are proposals. Whether an entity is tenant-scoped is frequently a **business**
decision that no static rule can derive — a pricing-tier entity may be per-programme with
nothing in its shape to say so. Present the inventory, then have the developer confirm or
correct it. Do not proceed on the proposal alone.

The audit is **static analysis only** — it reads C# sources and never queries a running
backend, because Phase 1 has to work before the first rebuild. Known limitation: entities
that exist only as configuration, with no C# class, are invisible to it.

## Related skills

- `shesha-developer:domain-model` — entity and migration mechanics for Phase 3
- `shesha-developer:shesha-app-layer` — app service and DTO patterns for Phase 5
- `shesha-utils:harden-permissions` — the finance endpoint lock-down in Phase 3

## Out of scope

- **Per-tenant databases.** Single shared database only.
- **Tenant self-signup or a provisioning UI.**
- **Moving a person between tenants.** ABP has no supported path; assignment is effectively
  permanent, and a person in two programmes is two identities. Username and email
  uniqueness is per tenant, so this is legal.
- **0.43-class backends.** Use `shesha-developer-0-43`.
