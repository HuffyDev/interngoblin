import { test, mock } from "node:test";
import assert from "node:assert/strict";

process.env.SESSION_SECRET = "test-secret";
process.env.X_CLIENT_ID = "cid";
process.env.X_CLIENT_SECRET = "csecret";
mock.module("../src/x.js", { namedExports: { setOAuth2Session: async () => {} } });

const express = (await import("express")).default;
const { xConnectRouter } = await import("../src/xconnect.js");
const { logsKey } = await import("../src/logbuffer.js");

const app = express();
app.use(xConnectRouter());
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const post = (key) => fetch(`${base}/x/connect`, {
  method: "POST",
  redirect: "manual",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ key }),
});

test("connect page shows the callback URI", async () => {
  const html = await (await fetch(`${base}/x/connect`)).text();
  assert.ok(html.includes("https://interngoblin.replit.app/x/callback"));
});

test("wrong key is refused", async () => {
  assert.equal((await post("nope")).status, 403);
});

test("right key redirects to X asking for media.write", async () => {
  const res = await post(logsKey());
  assert.equal(res.status, 302);
  const url = new URL(res.headers.get("location"));
  assert.match(url.hostname, /(^|\.)(x|twitter)\.com$/);
  assert.ok(url.searchParams.get("scope").split(" ").includes("media.write"));
  assert.equal(url.searchParams.get("redirect_uri"), "https://interngoblin.replit.app/x/callback");
});

test("callback with unknown state is refused", async () => {
  const res = await fetch(`${base}/x/callback?state=bogus&code=abc`);
  assert.equal(res.status, 400);
});
