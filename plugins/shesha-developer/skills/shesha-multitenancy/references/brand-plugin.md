# Brand plugin and tenant resolution — Phase 6

**Templates:** `assets/brand-index.ts.template`, `assets/BrandPlugin.tsx.template`,
`assets/useTenantResolver.ts.template`, `assets/app-provider-wiring.md`.

Target: the Shesha **adminportal** (Next.js, `@shesha-io/reactjs`). Dynamic and anonymous
forms render here.

## The frontend plugin pattern

A plugin exposes app-specific data to Shesha form scripts as `application.<name>.*`:

- put it in `src/definitions/<name>/<Name>Plugin.tsx`;
- call `useApplicationPlugin({ name, data, buildMetadata })`;
- mount the component **inside** `<ShaApplicationProvider>` in `app-provider.tsx`.

`buildMetadata` is what makes the fields appear in the form designer's code editors — declare
each one (`addString`, `addObject`, …) or the data is present at runtime but invisible to
authors.

Brand itself resolves from the **hostname**, so it works during SSR from the request `Host`
header and in the browser from `window.location`.

### The host-shadowing hazard

`brand-index.ts.template` strips a known app-name prefix before matching the brand token, and
this is not defensive padding — it is a bug that occurred.

Deployment hosts were named `<app-name>-adminportal-<tenant>-<env>.shesha.app`. The app name
itself **contained a brand token**, so on every host the app-name prefix matched first and
every tenant resolved to the wrong brand — including hosts for the *other* tenant. Stripping
the known prefix first lets the real tenant slug decide.

If your app name contains any brand key as a substring, you need this. Check before assuming
you do not.

## The tenant-resolution chain

```
hostname
  → detectBrand()                                   brand key
  → POST /api/services/<Module>/Account/IsTenantAvailable   { tenancyName: brand.key }
  → { state, tenantId }
  → persist: localStorage["TENANT"] + Abp.TenantId cookie
  → inject:  Abp.TenantId header via buildHttpRequestHeaders
```

Why all three sinks, rather than just the header:

- **`localStorage["TENANT"]`** is read by `@shesha-io/reactjs`'s data / CRUD /
  form-submission client to set the header itself — verified in the shipped bundle. This is
  the load-bearing path for form submissions, including registration.
- **The `Abp.TenantId` cookie** is read by the backend's cookie resolver on same-origin
  requests, and seeds the value **synchronously** across a reload, before any async resolution
  completes.
- **`buildHttpRequestHeaders`** covers the clients that read neither.

The hook seeds from cache synchronously on first render for exactly that reason, and on a
network failure keeps whatever is cached rather than blocking the app.

**The key is `Abp.TenantId` — with a dot — everywhere it appears** (header and cookie alike).
Verified by reading `session.tenantId` back from `GET /AbpUserConfiguration/GetAll`: neither
`abp-tenantid` (hyphen) nor `__tenant` resolves on this build, despite `__tenant` being ABP's
documented default elsewhere. If tenant resolution silently yields host, check the spelling of
this key first.

**The `default`/unbranded brand means host (null tenant)** — a neutral landing experience. It
must actively *clear* the persisted tenant, or a user who visits a branded host and then the
neutral one keeps the stale tenant.

**Resolve by name, never by id.** Tenant ids differ per environment.

## Login rewiring

Replace the stock **"Sign In"** action on the login form with a script that calls the
backend-driven endpoint, because the stock action posts to `/api/TokenAuth/Authenticate`
**without** the tenant header — Shesha's auth client does not use the header builders that
read the persisted tenant, so `buildHttpRequestHeaders` does not cover it.

The script must:

1. `POST /api/services/<Module>/Account/Authenticate` with
   `{ userNameOrEmailAddress, password, tenancyName: brand.key === 'default' ? null : brand.key }`;
2. store the token under Shesha's default `accessTokenName` constant, as
   `btoa(JSON.stringify({ accessToken, expireInSeconds, expireOn }))` — the library reads it
   back with `JSON.parse(decodeBase64(...))`, and `btoa` round-trips correctly for this ASCII
   payload;
3. **full-page reload** via `window.location.href`, so Shesha bootstraps the session from the
   stored token. A client-side route change leaves the app unauthenticated.

### Role routing: read permissions, not JWT role claims

Deciding where to land the user is where this goes wrong.

Shesha **ShaRoles** live in `frwk.roles` (as configuration items) with appointments in
`frwk.role_appointments`. They **never appear in JWT ABP role claims**. ABP roles in
`AbpRoles` are a separate, unrelated system.

So a login script that reads role claims from the JWT finds nothing and sends every user down
the same branch — the symptom is a member landing on the admin dashboard, which looks like a
missing role assignment and is not.

Decide from **granted permissions** instead:

```
GET /AbpUserConfiguration/GetAll   with Authorization: Bearer <token>
  → result.auth.grantedPermissions
```

Test for a permission the target role grants and the other role does not. Permission grants
for a global ShaRole have a null tenant, so they are visible to every tenant.

### Export the form markup before you edit it

Form configuration pushed through the API takes effect on the running backend but **can revert
on restart**. Durable persistence means exporting the form to a committed config package.

So: **export before editing.** Without it, "restore the previous markup" is not a rollback you
can actually perform, and Phase 6's rollback line is a fiction.

## Gate

Log in from a **clean browser context** on each brand host, and confirm the landing page
matches the role.

Clean context is not optional. A stale token in an existing context reproduces the
"tenant B can't log in" false negative described in `auth-under-tenancy.md`, so a dirty context
can fail a correct implementation. Commands in `verification.md`.

## Rollback

Restore the exported form markup, remove the header injection, unmount the plugin. The backend
endpoints from Phase 5 are unaffected and can stay.
