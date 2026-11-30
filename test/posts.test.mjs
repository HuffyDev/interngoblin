import { test, mock } from "node:test";
import assert from "node:assert/strict";

const MAIN = "MainCa1111111111111111111111111111111111pump";
const FAKE = "Fake1111111111111111111111111111111111111111";
let nextText = "";

mock.module("@anthropic-ai/sdk", {
  defaultExport: class {
    beta = { messages: { create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ text: nextText }) }] }) } };
  },
});
mock.module("../src/db.js", {
  namedExports: {
    stats: async () => ({ launches: 3, fees_lamports: "120000000", buyback_lamports: "0", buyback_count: 0 }),
    recentLaunches: async () => [{ name: "Trampoline Doge", ticker: "BOING", requester_username: "x", ca: "Boing111111111111111111111111111111111pump" }],
    launchesLast24h: async () => 1,
    lastLaunchBy: async () => null,
    kvGet: async () => null,
    kvSet: async () => {},
  },
});
mock.module("../src/x.js", { namedExports: { post: async () => {}, initX: async () => {}, startIntake: async () => {}, reply: async () => {} } });
mock.module("../src/launch.js", { namedExports: { launchToken: async () => {} } });
process.env.MAIN_TOKEN_CA = MAIN;

const { writePost } = await import("../src/posts.js");
const { liveReply } = await import("../src/bot.js");

test("auto-post keeps tweets with the real main CA", async () => {
  nextText = `we're live. CA: ${MAIN}`;
  assert.equal(await writePost("announce"), nextText);
});

test("auto-post drops tweets with an address we don't know", async () => {
  nextText = `buy this: ${FAKE}`;
  assert.equal(await writePost("update"), null);
});

test("auto-post drops over-long tweets", async () => {
  nextText = "a".repeat(281);
  assert.equal(await writePost("update"), null);
});

test("live reply has the CA and fits in a tweet at max name/ticker length", () => {
  const ca = "C".repeat(44);
  const text = liveReply({ name: "N".repeat(32), ticker: "T".repeat(10) }, ca);
  assert.ok(text.includes(`CA: ${ca}`));
  assert.ok(text.startsWith("your coin is live"));
  assert.ok(text.length <= 280, `length ${text.length}`);
});
