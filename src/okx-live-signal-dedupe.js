/**
 * Durable Object coordinator for atomic, fail-closed signal-alert deduplication.
 * One named object serializes claims across overlapping scheduler invocations.
 * A six-hour epoch bucket permits a new alert window without expiring an in-flight
 * claim; pending/uncertain states remain blocked rather than risking duplicates.
 */
const KEY_PATTERN = /^live-signal-v1:(BTC-USDT-SWAP|ETH-USDT-SWAP):WATCH_LONG_SETUP:[0-9]{1,16}$/;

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

    // For SQLite-backed Durable Objects, Cloudflare documents direct ctx.storage
    // operations inside transaction() as participating in that transaction.
    // The txn argument is obsolete for the SQLite backend.
    const result = await this.ctx.storage.transaction(async () => {
      const current = await this.ctx.storage.get(key);

      if (action === "claim") {
        if (current !== undefined) {
          return { claimed: false, state: current.state };
        }
        await this.ctx.storage.put(key, { state: "pending", updatedAt: Date.now() });
        return { claimed: true, state: "pending" };
      }

      if (action === "release") {
        // Only a pending claim may be released, and only when no message was sent.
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
