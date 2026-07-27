# Stamping, sharing and host access — Phases 4 and 7

Three small pieces that make tenancy behave correctly on writes, on shared configuration, and
for the super-admin. Templates in `assets/`; replace `{{MODULE_NAMESPACE}}` and
`{{MODULE_NAME}}` with your module's values.

## Phase 4a — write-side tenant stamping

**Template:** `assets/TenantIdPreInsertListener.cs.template`

### Why it is needed

Shesha's NHibernate stack has **no** write-side tenant stamping. Its interceptor
(`SheshaNHibernateInterceptor`) sets Id, CreationTime and CreatorUserId only, and there is no
`abp.nhibernate` package in the stack, so ABP's EF-style auto-set never runs.

Without this listener, `IMayHaveTenant` rows persist with a null TenantId — that is, into
**host** — and then become invisible to the very tenant that created them. Reads are filtered
from Phase 3 onward, so the symptom is data that vanishes the moment it is saved.

### How it works

On `IPreInsertEventListener.OnPreInsert`, when the entity is `IMayHaveTenant`, its `TenantId`
is null, and the session *has* a tenant, it stamps `AbpSession.TenantId`.

Three details in the template that are not obvious and must survive adaptation:

1. **Both the entity property and `@event.State[]` must be set.** Mutating only the entity
   leaves the value out of the INSERT — NHibernate persists the state snapshot. This is the
   same pattern Shesha itself uses for CreationTime and CreatorUserId.
2. **`IAbpSession` is resolved per call, not injected once.** NHibernate listeners are
   singletons; `IAbpSession` is a singleton whose `TenantId` is computed per call from the
   ambient request. Resolve it from the container each time, as
   `SheshaNHibernateInterceptor` does.
3. **A null session tenant leaves `TenantId` null deliberately.** Host-context inserts
   *should* be host-owned. Do not "fix" this by defaulting to a tenant.

An explicitly-set TenantId is never overwritten, so backfill and seeding code that sets the
tenant itself keeps working.

### Registration

Register as an NHibernate pre-insert listener in the web-core module. Reference
implementation: `MembershipManagementWebCoreModule.cs`, around line 84.

## Phase 4b — shared reference-list items

**Template:** `assets/TenantAwareReferenceListHelper.cs.template`

### Why it is needed

Shesha's `ReferenceListItem` **itself implements `IMayHaveTenant`** — column
`frwk.reference_list_items.tenant_id`. With multitenancy on, a tenant session is restricted
to items whose `tenant_id` equals its own, and per `feasibility-and-traps.md` the filter does
**not** fall back to host rows.

Every reference-list item in a normal database is host-owned with a null tenant. So the
symptom is stark and easy to misread: **every dropdown in the app is empty for every tenant
user, while the host sees all of them.**

Reference lists are shared application configuration — identical for every tenant — so the
items must be visible to all.

### How it works

The framework `ReferenceListHelper` is the single read path for items: the dropdown endpoint
resolves through `ReferenceListManager.MapToDtoAsync → IReferenceListHelper.GetItemsAsync`,
and server-side display-text and export resolution use the same helper. The template is a
decorator that wraps every **item** read in `DisableFilter(MayHaveTenant)` and delegates
list-definition reads and cache management untouched (`frwk.reference_lists` has no tenant
column, so those need no wrapping).

Two adaptation notes:

- Inject the **concrete** `ReferenceListHelper`, not the interface, or you create a
  self-resolution loop. ABP registers it `WithService.Self` by convention, so this works and
  keeps its singleton caches and cache-invalidation handlers intact.
- **A backend restart is required after deploying this.** The item cache is per tenant, and
  partitions already cached as empty will not refill until the in-memory cache is cleared.

### Registration

Register as the default `IReferenceListHelper`, replacing the framework registration, in the
web-core module's `Initialize`. Reference implementation:
`MembershipManagementWebCoreModule.cs`, around line 124.

### Do not "fix" empty dropdowns by stamping items per tenant

The tempting alternative — give each tenant its own copy of every reference-list item — is
wrong in a way that is hard to reverse:

- items stamped to tenant A become invisible to tenant B **and to the host**;
- the reference lists then diverge per tenant, so a code-based enum no longer matches what
  any given tenant sees;
- config exports and imports start carrying tenant-specific item sets.

**Seed reference-list items at host level and share them on read.** That is what this
decorator is for.

> **Related hazard, worth knowing before you debug an empty list.** A reference list can also
> render empty for a reason that has nothing to do with tenancy: a `.shaconfig` config-package
> import whose reference-list entries carry `"Items": null` will, on startup, soft-delete every
> item of that list and insert nothing. Before blaming the tenant filter, check
> `frwk.reference_list_items.is_deleted` for the list — if the items are present but
> soft-deleted, the cause is the import, not tenancy.

## Phase 7 — host sees all tenants

**Template:** `assets/HostSeesAllTenantsActionFilter.cs.template`

### Why it is needed

With multitenancy enabled, the `MayHaveTenant` filter restricts the **host** context
(TenantId null) to host-owned rows. So the super-admin — the one account that should see
everything — sees the least. It cannot administer any tenant's data.

### How it works

For an authenticated host request, disable `AbpDataFilters.MayHaveTenant` for the duration of
the action.

Three details that matter:

1. **Guard on `UserId` as well as `TenantId`.** The test is
   `AbpSession.UserId.HasValue && AbpSession.TenantId == null`. A null TenantId on an
   *anonymous* request must stay filtered — otherwise every public endpoint leaks every
   tenant's data. This is the single most important line in the file.
2. **It does reach Shesha's dynamic CRUD.** This is the non-obvious part, and the reason an
   MVC action filter is the right mechanism: disabling the filter on the ambient unit of work
   **propagates into the nested application-service units of work**, so
   `/api/dynamic/<module>/<Entity>/Crud/GetAll` returns all tenants' rows for the host.
   Verified live, not assumed.
3. **Handle the no-ambient-UoW case.** If there is no current unit of work, open one with the
   filter disabled so the app-service UoW nests inside it, and complete it **only** when the
   action succeeded or its exception was handled — otherwise dispose without completing so it
   rolls back. The template mirrors ABP's own UoW filter here.

### Registration

```csharp
options.Filters.AddService(typeof(HostSeesAllTenantsActionFilter), order: 2);
```

in `Startup.cs`'s MVC configuration.

### Gate

Host totals span all tenants while each member's totals stay isolated — compare the shapes,
not a single number. Commands in `verification.md`.

### Rollback

Deregister the filter. Phases 4a, 4b and 7 are independent: any one can be reverted without
touching the others.
