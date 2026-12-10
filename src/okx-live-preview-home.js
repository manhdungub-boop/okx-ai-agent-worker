const RESPONSE_HEADERS = Object.freeze({
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store, max-age=0",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff"
});

const AUTHENTICATED_PAGE = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>OKX AI Agent - Preview</title></head>
<body><main><h1>OKX AI Agent - Preview</h1>
<p>Môi trường kiểm thử riêng. Chưa bật giao dịch.</p>
<p role="status">Đã đăng nhập Google thành công. Phiên Live đã được xác thực.</p>
<p>Chế độ hiện tại: chỉ đọc. Không gửi lệnh giao dịch.</p>
<a href="/api/live/account/health">Kiểm tra trạng thái tài khoản OKX (chỉ đọc)</a>
</main></body></html>`;

export function createOkxLivePreviewHomeHandler({ authenticateRequest } = {}) {
  if (typeof authenticateRequest !== "function") {
    throw new Error("LIVE_PREVIEW_HOME_CONFIGURATION_INVALID");
  }
  return async function handleOkxLivePreviewHome(request) {
    if (!(request instanceof Request) || request.method !== "GET" ||
        new URL(request.url).pathname !== "/") return null;
    let reviewer = null;
    try { reviewer = await authenticateRequest(request); } catch { reviewer = null; }
    if (!reviewer || !Array.isArray(reviewer.roles) || !reviewer.roles.includes("reviewer")) return null;
    return new Response(AUTHENTICATED_PAGE, { status: 200, headers: RESPONSE_HEADERS });
  };
}
