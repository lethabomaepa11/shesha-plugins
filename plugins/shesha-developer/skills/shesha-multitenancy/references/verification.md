# Verification gates

One runnable gate per phase. A phase is not done until its gate passes — do not advance on
"it compiled" or "it looked right".

Placeholders: `<BE>` backend base URL, `<DB>` database, `<SQL>` sqlcmd connection flags
(e.g. `-S localhost,1433 -U sa -P <pw> -C -N`), `<Module>` the module name in custom service
routes, `<Entity>` a tenant-scoped entity, `<T>` a tenant id resolved by name.

## Phase 0 — preflight

```bash
grep -rhoE '<PackageReference Include="Shesha[^"]*" Version="[^"]*"' backend/src/*/*.csproj | sort -u
```

**Expected:** Shesha 0.45.x. Anything 0.43-class → **halt**, use `shesha-developer-0-43`.

Then confirm, in writing: git tree clean (`git status --porcelain` empty), **database backup
taken and restorable**, and the developer has accepted logical over physical isolation.

## Phase 1 — audit

```bash
node scripts/audit-tenancy.js --domain <path-to-Domain-project>/Domain
```

**Expected:** every domain entity appears in exactly one of the four groups. Finance-exposed
entities are listed with their properties.

**Gate is human:** the developer has confirmed or corrected the tenant-scoped list. The two
proposal lists are heuristics — a business-owned entity with no owner reference (a pricing tier,
say) will be proposed as shared and is not. Do not proceed on the proposal alone.

## Phase 2 — multitenancy enabled, tenants provisioned

```bash
sqlcmd <SQL> -d <DB> -W -s"|" -Q "
SELECT Id, TenancyName, Name, IsActive, ISNULL(ConnectionString,'(null)') AS conn
FROM AbpTenants ORDER BY Id;"
```

**Expected:** one row per tenant, `IsActive = 1`, `conn = (null)` for every row. A non-null
connection string means it will try a per-tenant database and fail.

**Also:** each `TenancyName` is character-for-character the frontend brand key. Compare them
side by side; a near-miss here fails silently much later.

Host reads still work:

```bash
curl -s "<BE>/api/services/app/ConfigurationItem/GetAll?maxResultCount=1" -H "Authorization: Bearer <host-token>" -o /dev/null -w "%{http_code}\n"
```

**Expected:** `200`.

## Phase 3 — the isolation proof

The most important gate in the migration: the first evidence tenancy works rather than compiles.

```bash
for T in "" 3 4; do
  echo -n "tenant='${T:-host}': "
  curl -s "<BE>/api/dynamic/<Module>/<Entity>/Crud/GetAll?maxResultCount=1" \
    -H "Authorization: Bearer <token-for-that-tenant>" \
    ${T:+-H "Abp.TenantId: $T"} | python -c "import json,sys; print('totalCount', json.load(sys.stdin)['result']['totalCount'])"
done
```

**Expected:** each tenant's `totalCount` is strictly less than the sum, and the tenants'
counts do not overlap. Spot-check that no row id returned for tenant A appears for tenant B.

Before Phase 7 the host sees only host-owned rows — that is correct at this stage, not a
failure.

## Phase 4 — stamping and shared reference lists

**Stamping** — create a row as a tenant user, then:

```bash
sqlcmd <SQL> -d <DB> -W -s"|" -Q "
SELECT TOP 1 Id, TenantId FROM <table> ORDER BY CreationTime DESC;"
```

**Expected:** `TenantId` equals the creating session's tenant. **Null means the listener is not
firing** — the most likely cause is that `@event.State[]` was not set alongside the entity
property, so the value was dropped from the INSERT.

**Shared reference lists** — as a tenant user:

```bash
curl -s "<BE>/api/services/app/ReferenceList/GetItems?..." -H "Authorization: Bearer <tenant-token>" \
  | python -c "import json,sys; print(len(json.load(sys.stdin)['result']), 'items')"
```

**Expected:** the same non-zero count the host sees. Zero means either the decorator is not
registered, or **the backend was not restarted** — the item cache is per tenant and an
empty partition stays empty until the cache clears.

If items are missing for the host too, this is not a tenancy fault. Check
`frwk.reference_list_items.is_deleted` — a config-package import can soft-delete them
(`host-and-sharing.md`).

## Phase 5 — the auth curl matrix

Run all four. The fourth is the one that matters.

```bash
# 1. host user, no tenancy → succeeds
curl -s -X POST "<BE>/api/services/<Module>/Account/Authenticate" -H "Content-Type: application/json" \
  -d '{"userNameOrEmailAddress":"admin","password":"<pw>","tenancyName":null}' \
  | python -c "import json,sys; print('1 host:', 'accessToken' in str(json.load(sys.stdin)))"

# 2. tenant member, correct tenancy, NO token → succeeds
curl -s -X POST "<BE>/api/services/<Module>/Account/Authenticate" -H "Content-Type: application/json" \
  -d '{"userNameOrEmailAddress":"<member>","password":"<pw>","tenancyName":"<brand>"}' \
  | python -c "import json,sys; print('2 member:', 'accessToken' in str(json.load(sys.stdin)))"

# 3. tenant member, WRONG tenancy → fails
curl -s -X POST "<BE>/api/services/<Module>/Account/Authenticate" -H "Content-Type: application/json" \
  -d '{"userNameOrEmailAddress":"<member>","password":"<pw>","tenancyName":"<other-brand>"}' \
  | python -c "import json,sys; print('3 wrong tenant rejected:', 'accessToken' not in str(json.load(sys.stdin)))"

# 4. THE IMMUNITY CASE: tenant member, correct tenancy, STALE HOST TOKEN → must still succeed
curl -s -X POST "<BE>/api/services/<Module>/Account/Authenticate" -H "Content-Type: application/json" \
  -H "Authorization: Bearer <stale-host-token>" \
  -d '{"userNameOrEmailAddress":"<member>","password":"<pw>","tenancyName":"<brand>"}' \
  | python -c "import json,sys; print('4 immune to stale token:', 'accessToken' in str(json.load(sys.stdin)))"
```

**Expected:** `True`, `True`, `True`, `True`.

Case 4 failing means the tenant is **not** coming from the body and you have rebuilt the stock
endpoint's weakness. For contrast, run case 4 against `/api/TokenAuth/Authenticate` — it
**fails**, and that difference is the entire justification for the custom service.

Decode an issued token and confirm its tenant claim matches the requested tenancy.

## Phase 6 — login from a clean context

Browser-driven, per brand host:

1. Open a **fresh** browser context (no stored token). Non-negotiable — a stale token in a
   reused context reproduces the "tenant B can't log in" false negative and will fail a correct
   implementation.
2. Navigate to the brand host's login page.
3. Confirm the request goes to `/api/services/<Module>/Account/Authenticate`, not
   `/api/TokenAuth/Authenticate`.
4. Confirm the response is 200, a token is stored, and the page leaves `/login`.
5. Confirm the landing page matches the user's role.

**Expected:** identical behaviour on every brand host. Asymmetry between brands is a token or
hostname-detection fault, not a backend one.

Also confirm `application.brand.key` resolves in a form script, and that the app-name prefix is
not shadowing the tenant slug on deployment-style hostnames.

## Phase 7 — host spans all tenants

```bash
sqlcmd <SQL> -d <DB> -W -s"|" -Q "
SELECT ISNULL(CAST(TenantId AS varchar(10)),'host') AS tenant, COUNT(*) n
FROM <table> GROUP BY TenantId ORDER BY 1;"
```

Then compare against the API as host and as each member.

**Expected:** the host's `totalCount` equals the **sum across all tenants** from SQL; each
member's equals **its own tenant's** count. Compare the shape, not one number.

Then confirm an **anonymous** request is still filtered:

```bash
curl -s "<BE>/api/dynamic/<Module>/<Entity>/Crud/GetAll?maxResultCount=1" -o /dev/null -w "%{http_code}\n"
```

**Expected:** 401/403, or a host-only result — **never** all tenants' rows. If anonymous
requests see everything, the filter is missing its `UserId.HasValue` guard, which is a data
leak, not a bug to note and move past.

## Phase 8 — backfill

```bash
sqlcmd <SQL> -d <DB> -W -s"|" -Q "
SELECT ISNULL(CAST(TenantId AS varchar(10)),'host') AS tenant, COUNT(*) n FROM AbpUsers GROUP BY TenantId ORDER BY 1;
SELECT TableName, COUNT(*) rows_backed_up FROM dbo._TenantMoveBackup GROUP BY TableName ORDER BY TableName;"
```

**Expected:** the per-tenant distribution matches the plan, exactly one host user remains (the
super-admin), and `_TenantMoveBackup` has a row for every moved row.

**Prove the reversal before trusting the move** — reverse one row, confirm it returns to its old
tenant, then re-apply.

Finally re-run the Phase 7 gate. The host must still see everything after the move; if it does
not, you have lost administrative visibility of the data you just moved.
