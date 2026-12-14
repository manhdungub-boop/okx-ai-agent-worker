# Live read-only credential and account identity isolation (Preview)

## Purpose

Preview account-health and accounting paths must use a dedicated OKX Live API key with Read permission only. A key with Trade or Withdraw capability is not accepted for these paths. Accounting data must also remain bound to the same OKX account UID that originally populated the ledger.

## Required bindings

- `OKX_LIVE_READONLY_API_KEY`
- `OKX_LIVE_READONLY_SECRET_KEY`
- `OKX_LIVE_READONLY_PASSPHRASE`

The handlers never use legacy `OKX_LIVE_*` bindings as a fallback for normal account reads.

## Runtime permission gate

Before reading balances, positions, position risk, fills, or funding history, the handler calls `GET /api/v5/account/config` and requires exactly one response row with the raw `perm === "read_only"` value. Missing, combined, unknown, duplicate, whitespace-padded, or otherwise malformed permissions fail closed. The API key values are never returned or logged.

## Accounting account-identity gate

The accounting ledger is scoped to one account. On the first use of the dedicated Read-only key:

1. The dedicated key performs `GET /api/v5/account/config` and must return exact `perm === "read_only"` plus a numeric account `uid`.
2. If the ledger is genuinely empty (no equity baseline, no equity snapshot, and no PnL import streams), the verified UID is bound directly. Legacy credentials are not required.
3. If the ledger already contains accounting data but has no stored identity, the legacy key previously used by the accounting path performs only the same read-only GET request as a migration reference.
4. For a populated legacy ledger, both responses must contain one row, exact `perm === "read_only"`, and the same numeric `uid`.
5. The verified UID is stored in reviewer Durable Object metadata under the execution scope. The UID is not included in handler responses.
6. If a populated ledger cannot be compared, either key has a non-read-only permission, identity data is malformed, or the UIDs differ, accounting sync stops before equity or PnL writes.

On subsequent syncs, the dedicated key's UID must match the stored scope identity. A different account UID is rejected before any ledger writes. The identity binding is internal-RPC protected and cannot be changed by a normal reviewer request.

## Operator procedure (not performed by this change)

1. Create a separate OKX API key with Read permission only; do not enable Trade, Withdraw, Transfer, or other write permissions.
2. Store the three values directly in the isolated Preview Worker secrets using the exact binding names above. Never paste them into chat, GitHub, Notion or source files.
3. Verify the dedicated key's permission in OKX and confirm the runtime returns only `read_only` from `/api/v5/account/config`.
4. Keep the legacy key only until the one-time account UID comparison has completed. It must also return exact `read_only`; if it does not, stop and perform an explicitly reviewed account-identity migration rather than bypassing the gate.
5. Only after source review, exact-head CI/CodeQL, and independent review should any Preview deployment be considered. This PR does not change Cloudflare bindings or deploy anything.
6. After verifying no other dependency uses the legacy bindings, remove those old Preview secrets as a separate operator-approved action.

## Scope and exclusions

- Source/tests/docs only; no Worker deployment, Cloudflare secret change, OKX API key creation, permission edit, order, or Production change.
- Live execution routes remain disabled. This change is only a least-privilege gate for read-only account health and accounting.
