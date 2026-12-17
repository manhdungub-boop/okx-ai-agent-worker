/**
 * Durable Object coordinator for atomic, fail-closed signal-alert deduplication.
 * Abandoned pre-send reservations may be reclaimed after a bounded lease.
 * Ambiguous deliveries remain blocked; explicit Telegram API rejections may
 * be retried after a bounded, owner-checked retry deadline.
 */
const KEY_PATTERN = /^live-signal-v1:(BTC-USDT-SWAP|ETH-USDT-SWAP):WATCH_LONG_SETUP$/;
const CLAIM_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEDUPE_WINDOW_MS = 6 * 60 * 60 * 1000;
const PENDING_LEASE_MS = 120 * 1000;

export class OkxLiveSignalDedupeCoordinator {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    if (request.method !== "POST") {
      return Response.json({ error: "METHOD_NOT_ALLOWED" }, { status: 405 });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "INVALID_JSON" }, { status: 400 });
    }

    const { action, key, claimId, marketDataTimestamp, retryAfterSeconds } = body ?? {};
    if (!KEY_PATTERN.test(key ?? "") ||
        !["claim", "begin_send", "sent", "uncertain", "rejected", "release"].includes(action) ||
        (action === "rejected" && (!Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds < 0 || retryAfterSeconds > 86400)) ||
        !CLAIM_ID_PATTERN.test(claimId ?? "")) {
      return Response.json({ error: "INVALID_DEDUPE_OPERATION" }, { status: 400 });
    }

    const result = await this.ctx.storage.transaction(async () => {
      const now = Date.now();
      const current = await this.ctx.storage.get(key);

      if (action === "claim") {
        if (current?.state === "pending") {
          const age = now - current.createdAt;
          if (!Number.isFinite(current.createdAt) || age < 0 || age < PENDING_LEASE_MS) {
            return { claimed: false, state: "pending" };
          }
          await this.ctx.storage.put(key, { state: "pending", claimId, createdAt: now, updatedAt: now });
          return { claimed: true, state: "pending", claimId };
        }
        if (current?.state === "sent" &&
            (!Number.isFinite(current.updatedAt) || current.updatedAt > now ||
             now - current.updatedAt < DEDUPE_WINDOW_MS)) {
          return { claimed: false, state: "sent" };
        }
        if (current?.state === "rejected") {
          if (!Number.isSafeInteger(current.retryAt) || current.retryAt < 0) {
            return { claimed: false, state: "rejected" };
          }
          if (now < current.retryAt) return { claimed: false, state: "rejected" };
        }
        if (current !== undefined && current.state !== "sent" && current.state !== "rejected") {
          return { claimed: false, state: current.state ?? "invalid" };
        }
        await this.ctx.storage.put(key, { state: "pending", claimId, createdAt: now, updatedAt: now });
        return { claimed: true, state: "pending", claimId };
      }

      if (!current || current.claimId !== claimId) {
        if (action === "release") return { released: false, state: current?.state ?? "missing" };
        if (action === "begin_send") return { started: false, state: current?.state ?? "missing" };
        return { updated: false, state: current?.state ?? "missing" };
      }

      if (action === "release") {
        if (current.state !== "pending") return { released: false, state: current.state };
        await this.ctx.storage.delete(key);
        return { released: true };
      }

      if (action === "begin_send") {
        const age = now - current.createdAt;
        if (current.state !== "pending" || !Number.isFinite(current.createdAt) ||
            age < 0 || age >= PENDING_LEASE_MS ||
            !Number.isSafeInteger(marketDataTimestamp) || marketDataTimestamp <= 0 ||
            marketDataTimestamp > now || now - marketDataTimestamp > 30000) {
          return { started: false, state: current.state };
        }
        await this.ctx.storage.put(key, { ...current, state: "sending", updatedAt: now });
        return { started: true, state: "sending" };
      }

      if (current.state !== "sending") {
        return { updated: false, state: current.state };
      }
      if (action === "rejected") {
        const retryDelayMs = Math.max(60000, retryAfterSeconds * 1000);
        await this.ctx.storage.put(key, {
          state: "rejected", claimId, updatedAt: now, retryAt: now + retryDelayMs
        });
        return { updated: true, state: "rejected", retryAt: now + retryDelayMs };
      }
      await this.ctx.storage.put(key, { ...current, state: action, updatedAt: now });
      return { updated: true, state: action };
    });

    return Response.json(result, { status: 200 });
  }
}
