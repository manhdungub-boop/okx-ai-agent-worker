# Live read-only credential isolation (Preview source change)

## Purpose

The Preview account-health and accounting paths must not reuse a general Live API key that may also have Trade permission. Their only required exchange capability is private read access.

## Required bindings

- `OKX_LIVE_READONLY_API_KEY`
- `OKX_LIVE_READONLY_SECRET_KEY`
- `OKX_LIVE_READONLY_PASSPHRASE`

The handlers intentionally ignore the legacy `OKX_LIVE_API_KEY`, `OKX_LIVE_SECRET_KEY`, and `OKX_LIVE_PASSPHRASE` bindings. Do not copy a Trade-enabled key into the new bindings.

## Runtime gate

Before reading balances, positions, position risk, fills, or funding history, the handler calls `GET /api/v5/account/config` and requires exactly one response row with `perm === "read_only"`. Missing, combined, unknown, duplicate, or Trade/Withdraw permissions fail closed. The check is performed on each accounting sync and account-health request; the API key values are never returned or logged.

## Operator procedure (not performed by this change)

1. Create a separate OKX API key with Read permission only; do not enable Trade, Withdraw, Transfer, or other write permissions.
2. Store the three values directly in the isolated Preview Worker secrets using the exact binding names above. Never paste them into chat, GitHub, Notion or source files.
3. Verify the key's permission in OKX and confirm the runtime returns only `read_only` from `/api/v5/account/config`.
4. Only after source review, exact-head CI/CodeQL, and independent review should any Preview deployment be considered. This PR does not change Cloudflare bindings or deploy anything.
5. After verifying no other dependency uses the legacy bindings, remove those old Preview secrets as a separate operator-approved action.

## Scope and exclusions

- Source/tests/docs only; no Worker deployment, Cloudflare secret change, OKX API key creation, permission edit, order, or Production change.
- Live execution routes remain disabled. This change is only a least-privilege gate for read-only account health and accounting.

