# Wiring the brand plugin into `app-provider`

`app-provider.tsx` is app-specific, so this is instructions rather than a whole-file template.
Three changes, all in `adminportal/src/app/app-provider.tsx`.

## 1. Resolve the tenant

Call the hook **inside** the provider component, above the returned JSX:

```tsx
import { useTenantResolver } from "@/definitions/brand/useTenantResolver";

const tenantId = useTenantResolver(backendUrl);
```

`backendUrl` is whatever the app already passes to `ShaApplicationProvider` — reuse it rather
than reading the environment again, so a misconfigured backend fails in one place.

## 2. Inject the header

`ShaApplicationProvider` takes a `buildHttpRequestHeaders` prop. Add `Abp.TenantId`:

```tsx
<ShaApplicationProvider
  backendUrl={backendUrl}
  buildHttpRequestHeaders={() => {
    const headers: Record<string, string> = {};
    if (tenantId != null) headers["Abp.TenantId"] = String(tenantId);
    return headers;
  }}
>
```

The key is **`Abp.TenantId`** exactly — with a dot. `abp-tenantid` and `__tenant` do not
resolve on this build; both were tested.

Merge with any headers the app already builds instead of replacing them.

## 3. Mount the plugin

`BrandPlugin` must render **inside** `ShaApplicationProvider` — `useApplicationPlugin`
registers against the provider's context, so mounting it outside silently does nothing and
`application.brand` stays undefined in form scripts:

```tsx
<ShaApplicationProvider ...>
  <BrandPlugin />
  {children}
</ShaApplicationProvider>
```

## What this does and does not achieve

**Does:** every request made through the Shesha data, CRUD and form-submission clients carries
`Abp.TenantId`, and `application.brand.*` becomes available to form scripts.

**Does not:** make authenticated requests respect the header. The token claim wins — see
`references/auth-under-tenancy.md`. This wiring is what makes *anonymous* calls (registration
lookup, `IsTenantAvailable`, public endpoints) tenant-correct; authenticated correctness comes
from the tenant baked into the token at login.

Do not conclude from a passing header that login is fixed. It is not, until the login call
itself is repointed at the backend-driven endpoint.
