const NOT_FOUND_HEADERS = Object.freeze({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff"
});

/**
 * The isolated monitor sandbox has no public reviewer or account routes.
 * Reviewer OAuth and Live account snapshots are served by the shared Preview
 * Worker, which owns the stable, registered Google OAuth origin.
 */
export function createOkxLiveExecutionMonitorSandboxRouter() {
  return async function routeLivePreviewRequest() {
    return new Response(JSON.stringify({ error: "NOT_FOUND" }), {
      status: 404,
      headers: NOT_FOUND_HEADERS
    });
  };
}
