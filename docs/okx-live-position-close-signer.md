# Live full-position close signer (isolated source only)

## Scope
This module adds a dedicated signer for exactly `POST /api/v5/trade/close-position`. It is not imported by the Worker entrypoint, runtime, HTTP handlers, scheduler, or any deployed Worker. It does not perform network I/O or choose a position.

The signer validates a canonical body containing exactly:
- `instId`: BTC-USDT-SWAP or ETH-USDT-SWAP;
- `mgnMode: "isolated"`;
- `posSide: "long" | "short"`;
- `autoCxl: false`;
- `clOrdId`: a bounded client order ID.

Every field is bound to a separately supplied verified-position identity. The signer does not accept caller-supplied quantity, host, arbitrary path, or arbitrary body fields. It exposes only the signed fixed path and headers; the regional hostname is deliberately not selected here because the account registration region has not yet been independently verified.

## Independent gate
Construction requires `mode: "live"`, complete credentials, a private in-process signing authority, and the independent `positionCloseWriteEnabled: true` gate. This flag is not configured in any environment. No runtime or HTTP route can construct or invoke this module.

## Validation
Tests use Node WebCrypto and local HMAC verification with fixed fixtures. They cover fixed method/path, canonical body, allowlist, isolated margin, long/short side, explicit `autoCxl:false`, exact verified-position binding, independent gate, authority and clock. No OKX network request is made.

## Limitations
This is only a signer primitive. It is not a safe close workflow and must not be used alone. A separate client still needs reviewer authentication, exact confirmation, fresh position preflight/fingerprint, one-shot Durable Object claim, one POST maximum, redirect rejection, UNKNOWN/freeze handling, and read-only fill/position reconciliation. Attached TP/SL algos and conflicting pending orders must block the close. Independent review and Demo-first validation remain mandatory.

No Worker settings, secrets, bindings, routes, Cloudflare configuration, DNS, D1, deployment, or Production resources are changed. No real-money action is authorized.
