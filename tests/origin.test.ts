import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { loadSettings } from "../src/core/config.js";
import { fixture } from "./harness.js";

test("configured HTTPS proxy origin works without trusting forwarded headers or weakening reset", async (t) => {
  const f = await fixture(t, { publicOrigin: "https://dbforester.example.com", cookieSecure: true });
  const headers = { ...f.headers(f.admin), host: "127.0.0.1:9100", origin: "https://dbforester.example.com", "x-forwarded-proto": "https", "x-forwarded-host": "dbforester.example.com", "sec-fetch-site": "same-origin" };
  const request = (extra = {}) => f.http.inject({ method: "POST", url: "/api/auth/logout", headers: { ...headers, ...extra }, payload: {} });
  assert.equal((await request({ origin: "https://untrusted.example" })).statusCode, 403);
  assert.equal((await request({ "sec-fetch-site": "cross-site" })).statusCode, 403);
  assert.equal((await request({ "x-csrf-token": "invalid" })).statusCode, 403);
  const reset = await f.http.inject({ method: "GET", url: "/api/auth/reset-status", headers });
  assert.equal(reset.json().allowed, false);
  assert.equal((await f.http.inject({ method: "GET", url: "/api/auth/reset-challenge", headers })).statusCode, 403);
  assert.equal((await request()).statusCode, 200);
});

test("forwarded headers alone cannot enable an arbitrary HTTPS origin", async (t) => {
  const f = await fixture(t);
  const result = await f.http.inject({ method: "POST", url: "/api/auth/logout", headers: { ...f.headers(f.admin), host: "127.0.0.1:9100", origin: "https://dbforester.example.com", "x-forwarded-proto": "https", "x-forwarded-host": "dbforester.example.com" }, payload: {} });
  assert.equal(result.statusCode, 403);
  assert.equal(result.json().error.code, "ORIGIN");
});

test("public origin config accepts only HTTP origins and normalizes the default port", async (t) => {
  const f = await fixture(t), config = path.join(f.dataDir, "test.toml");
  for (const origin of ["https://dbforester.example.com:443/", "http://localhost:9100"]) {
    await fs.writeFile(config, `[security]\npublic_origin = ${JSON.stringify(origin)}\n`);
    assert.equal((await loadSettings({ config })).publicOrigin, new URL(origin).origin);
  }
  for (const origin of ["null", "file:///test", "https://user:secret@dbforester.example.com", "https://dbforester.example.com/path", "https://dbforester.example.com?a=1", "https://dbforester.example.com/#fragment"]) {
    await fs.writeFile(config, `[security]\npublic_origin = ${JSON.stringify(origin)}\n`);
    await assert.rejects(loadSettings({ config }), { code: "CONFIG_ERROR" });
  }
});
