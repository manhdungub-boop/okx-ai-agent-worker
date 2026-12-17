# Live signal scheduler — fail-closed recovery runbook (Preview V1)

## Scope and safety

This runbook applies only to the isolated Preview signal-alert scheduler and its
`OkxLiveSignalDedupeCoordinator` Durable Object. It does not authorize enabling
the scheduler, changing Cloudflare Production, enabling OKX order writes, or
placing trades.

The scheduler is alert-only. It has no OKX credentials, signer, order route, or
cancel route. The two-minute Cron must remain disabled until the release gates
are independently satisfied.

## State meanings

- `pending`: a pre-send claim. It may be reclaimed only after its 120-second
  lease expires. Claim ownership is bound to a UUID and transitions are atomic.
- `sending`: the atomic gate passed and the Telegram request may have started.
  The message may or may not have been delivered.
- `sent`: Telegram returned a successful response and the six-hour cooldown
  was committed.
- `uncertain`: delivery could not be determined, or a post-send state update
  failed. A duplicate must not be sent automatically.
- `rejected`: Telegram returned a parsed, explicit API rejection. This proves
  the message was not accepted; `retry_after` is honored up to 24 hours, with
  a minimum 60-second delay. Once `retryAt` expires, the next scheduled
  invocation may create a new owner-checked claim. This state is distinct from
  `uncertain`, which remains blocked indefinitely.

## Mandatory operator response

1. Keep `OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED=false`. Do not create or enable a
   Cron, deploy a scheduler, or manually invoke the private scheduler route
   while investigating.
2. Record the instrument, signal key, state, timestamps, deployment/commit
   identity, and sanitized error code. Never copy bot tokens, cron tokens,
   account credentials, or other secret values into logs or tickets.
3. Inspect the intended Telegram destination chat manually for the exact alert
   text and approximate send time. Do not assume that a network timeout means
   Telegram did not receive the message.
4. If the alert is visible, preserve the dedupe block for at least the full
   six-hour cooldown from the observed delivery time. Do not clear or shorten
   the state merely to make the scheduler run again.
5. If the alert is not visible, but delivery cannot be conclusively disproved,
   leave `sending`/`uncertain` blocked. Absence from a partial chat view is
   not proof of non-delivery.
6. A `rejected` record is retried automatically only after its validated
   `retryAt` deadline. Do not shorten that delay or manually alter the record.
   Do not edit Durable Object storage directly, delete the object, change its
   key, or invent a replacement claim. V1 has no operator reset endpoint and
   no automated recovery for `sending` or `uncertain`.
7. Any future recovery mechanism must be a separately reviewed change with
   authenticated operator authorization, immutable audit evidence, ownership
   checks, and tests proving that stale claimants cannot send or finalize. It
   must define how delivery is proven before re-arming. Until then, a blocked
   signal remains blocked.

## Release gate

V1 recovery is deliberately fail-closed. Explicit, parsed Telegram API
rejections are retryable only after their bounded `retryAt` deadline;
ambiguous `sending`/`uncertain` states have no supported reset path and
remain blocked indefinitely. This limitation must be accepted explicitly in
the release review before any scheduler deployment. If the operational owner
requires operator reset or automatic recovery for ambiguous delivery, do not
release V1; design and independently review that capability first.

## Explicit prohibitions

- Never re-send an alert solely because a request timed out.
- Never clear `sending` or `uncertain` to force a retry.
- Never use this alert scheduler as authorization to place an OKX order.
- Never change Production Worker, DNS, D1, secrets, or routes as part of this
  Preview-only runbook.
