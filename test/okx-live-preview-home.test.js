import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLivePreviewHomeHandler } from "../src/okx-live-preview-home.js";

test("Live Preview home confirms an authenticated reviewer session without exposing identity", async () => {
  const handler = createOkxLivePreviewHomeHandler({
    authenticateRequest: async () => ({ subject: "reviewer-subject", roles: ["reviewer"] })
  });
  const response = await handler(new Request("https://preview.example/"));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  const html = await response.text();
  assert.match(html, /Đã đăng nhập Google thành công/);
  assert.match(html, /Phiên Live đã được xác thực/);
  assert.match(html, /Chế độ hiện tại: chỉ đọc/);
  assert.doesNotMatch(html, /reviewer-subject/);
});

test("Live Preview home does not confirm a missing or unauthorized session", async () => {
  const handler = createOkxLivePreviewHomeHandler({ authenticateRequest: async () => null });
  const response = await handler(new Request("https://preview.example/"));
  assert.equal(response, null);
  const unauthorized = createOkxLivePreviewHomeHandler({
    authenticateRequest: async () => ({ subject: "x", roles: ["viewer"] })
  });
  assert.equal(await unauthorized(new Request("https://preview.example/")), null);
});

test("Live Preview home only handles the root GET route", async () => {
  const handler = createOkxLivePreviewHomeHandler({
    authenticateRequest: async () => ({ subject: "reviewer-subject", roles: ["reviewer"] })
  });
  assert.equal(await handler(new Request("https://preview.example/api/live/account/health")), null);
  assert.equal(await handler(new Request("https://preview.example/", { method: "POST" })), null);
});
