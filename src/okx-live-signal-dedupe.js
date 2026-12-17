/**
 * Durable Object coordinator for atomic, fail-closed signal-alert deduplication.
 * One stable record per instrument/setup provides a true rolling six-hour window.
 * Pending and uncertain deliveries never expire automatically.
 */
const KEY_PATTERN = /^live-signal-v1:(BTC-USDT-SWAP|ETH-USDT-SWAP):WATCH_LONG_SETUP$/;
const DEDUPE_WINDOW_MS = 6 * 60 * 60 * 1000;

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

    const { action, key } = body ?? {};
    if (!KEY_PATTERN.test(key ?? "") ||
        !["claim", "sent", "uncertain", "release"].includes(action)) {
      return Response.json({ error: "INVALID_DEDUPE_OPERATION" }, { status: 400 });
    }

    // SQLite-backed Durable Objects include direct ctx.storage operations in
    // transaction(); the legacy txn argument is obsolete for this backend.
    const result = await this.ctx.storage.transaction(async () => {
      const current = await this.ctx.storage.get(key);

      if (action === "claim") {
        if (current?.state === "pending" || current?.state === "uncertain") {
          return { claimed: false, state: current.state };
        }
        if (current?.state === "sent" &&
            (!Number.isFinite(current.updatedAt) ||
             Date.now() - current.updatedAt < DEDUPE_WINDOW_MS)) {
          return { claimed: false, state: "sent" };
        }
        await this.ctx.storage.put(key, { state: "pending", updatedAt: Date.now() });
        return { claimed: true, state: "pending" };
      }

      if (action === "release") {
        if (current?.state === "pending") {
          await this.ctx.storage.delete(key);
          return { released: true };
        }
        return { released: false, state: current?.state ?? "missing" };
      }

      if (current === undefined) {
        return { updated: false, state: "missing" };
      }
      if (current.state !== "pending") {
        return { updated: false, state: current.state };
      }

      await this.ctx.storage.put(key, { state: action, updatedAt: Date.now() });
      return { updated: true, state: action };
    });

    return Response.json(result, { status: 200 });
  }
}
