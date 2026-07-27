# Authentication under tenancy — Phase 5

**Templates:** `assets/AccountAppService.cs.template` plus its DTOs
(`IsTenantAvailableDtos`, `TenantLoginInput`, `TenantMemberRegistrationInput`). Replace
`{{MODULE_NAMESPACE}}` and `{{MODULE_NAME}}`.

## Why auth must be backend-driven

This is the structural decision the whole migration turns on, so it is restated here in full
rather than cross-referenced.

**ABP's tenant resolvers run only when the caller is not logged in.** An authenticated request
takes its tenant from the **token claim** and ignores the `Abp.TenantId` header, the cookie
and the querystring.

The Shesha frontend carries a **persistent bearer token**. Therefore:

- Header injection, cookie injection and localStorage tenant values are all **inert** for any
  request the frontend makes while a token exists.
- Registration through the stock endpoint lands on **host**, regardless of what the frontend
  sends.
- Login through stock `/api/TokenAuth/Authenticate` fails for a tenant user whenever a stale
  token from a previous session is present, because the stale token's claim wins over the
  correct header.

Verified by curl matrix, both directions:

| Caller | Header | Token | Result |
|---|---|---|---|
| host user | none, or `Abp.TenantId: 0` | none | succeeds |
| host user | tenant's id | none | fails |
| tenant member | correct tenant id | none | succeeds — issued JWT decodes to that tenant |
| tenant member | correct tenant id | **stale host token** | **fails** — "Invalid user name or password" |

**So the tenant must come from the request body**, where no token can override it. That is the
entire point of the custom service.

> The last row is the one that generates false bug reports. Its signature — "tenant A logs in,
> tenant B doesn't" — is a *stale token on the host you have been developing on all day*, not a
> backend asymmetry. Clearing the token makes both tenants behave identically.

## Five implementation requirements

Each of these cost time to discover and none is guessable from the framework's surface.

**1. The framework ABP `AccountAppService` is not exposed in this Shesha build.**
`/api/services/app/Account/IsTenantAvailable` returns **404**. You cannot call it; recreate the
endpoints you need as a custom anonymous service.

**2. Custom services route under `/api/services/<Module>/`, not `/app/`.**
So the endpoints land at `POST /api/services/<Module>/Account/Register`,
`.../Account/Authenticate`, `.../Account/IsTenantAvailable`. ABP strips the `Async` suffix when
building route names.

**3. Wrap framework calls in BOTH `AbpSession.Use(...)` and `CurrentUnitOfWork.SetTenantId(...)`.**

```csharp
using (AbpSession.Use(tenant.Id, AbpSession.UserId))
using (CurrentUnitOfWork.SetTenantId(tenant.Id))
{
    await _userManagementAppService.CreateAsync(input);
}
```

`SetTenantId` **alone throws `"Session.TenantId is null!"`** — entity-history auditing opens
nested units of work that the per-UoW scope does not cover, but the AsyncLocal
`AbpSession.Use` does. Both are required; neither is sufficient.

**4. Inject the CONCRETE `UserManagementAppService`.** The `IUserManagementAppService`
interface is **not IoC-registered** in this build, so resolving the interface fails at
startup.

**5. `CreatePersonAccountDto` lives in `Shesha.Persons`, not `Shesha.UserManagements`** —
despite the *service* being `Shesha.UserManagements.UserManagementAppService`. Its required
fields are `Password`, `PasswordConfirmation`, `FirstName`, `LastName`, `EmailAddress`, and
`TypeOfAccount` (a `ReferenceListItemValueDto`, i.e. `{ itemValue: n }`) is **mandatory** —
omitting it fails validation with a message that does not name it clearly.

## The endpoints

All anonymous. All resolve the tenant **by name**, never by id.

| Method | Route suffix | Purpose |
|---|---|---|
| `IsTenantAvailableAsync` | `/Account/IsTenantAvailable` | brand key → `{ state, tenantId }` from the `AbpTenant` registry; unknown name returns a not-available state rather than throwing |
| `RegisterAsync` | `/Account/Register` | creates User + Person inside the resolved tenant |
| `AuthenticateAsync` | `/Account/Authenticate` | issues a JWT scoped to the resolved tenant; immune to a stale token |
| `ResolveUsernameByPhoneAsync` | `/Account/ResolveUsernameByPhone` | phone → username, for phone-entry login and reset flows |

## Token issuance in `AuthenticateAsync`

It mirrors the framework `TokenAuthController`, because the token must be indistinguishable
from a stock one — the frontend and every downstream filter read it the same way:

```
LoginAsync(user, pass, null, tenancyName, shouldLockout: true)
  → CreateJwtClaims  (adds sub / jti / iat to the identity claims)
  → new JwtSecurityToken(issuer, audience, claims, utcNow, expiresOn, signingCredentials)
     signed via the injected TokenAuthConfiguration
  → EncryptedAccessToken = SimpleStringCipher.Instance.Encrypt(token, <cipher key>)
```

Returns `Shesha.Models.TokenAuth.AuthenticateResultModel`. Constructor dependencies to add:
`LogInManager`, `ShaLoginResultTypeHelper`, `TokenAuthConfiguration`, and
`IRepository<Person, Guid>` — all IoC-registered in `Shesha.Framework` / `Shesha.Authorization`.

> **When the framework moves, re-derive rather than guess.** This shape was recovered by
> decompiling: `ilspycmd <dll> -t <FullTypeName>`, with `TokenAuthController` in
> `Shesha.Application.dll` and the login and token types in `Shesha.Framework.dll`. Cheaper
> than reverse-engineering from behaviour.

## Also fix these under tenancy

Registration is not the only write path that lands a Person:

- **A role auto-assign handler** that opens its own `Begin()` unit of work inherits no tenant
  — add `SetTenantId(user.TenantId)`.
- **Raw-SQL updates** in approval or promotion flows bypass the NHibernate filter — add
  `AND TenantId = :tenantId`.
- **Guest or secondary-person creation** in other services inserts with no tenant unless the
  Phase 4 listener is already in place.

## Gate

The curl matrix above, **including the stale-host-token immunity case**: a tenant member with
the correct `tenancyName` and a stale **host** bearer token must still authenticate. Stock
`/api/TokenAuth/Authenticate` fails exactly that case, and the contrast is the point of the
gate — if your new endpoint also fails it, the tenant is not coming from the body. Commands in
`verification.md`.

## Rollback

Remove the service and its DTOs. The stock endpoints are untouched throughout, so nothing else
has to be undone — though note that until Phase 6 repoints the frontend, the app is still
using the stock login and so still has the stale-token failure mode.
