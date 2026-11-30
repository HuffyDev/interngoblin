import { test, mock } from "node:test";
import assert from "node:assert/strict";

process.env.DRY_RUN = "false";
process.env.PINATA_API = "aaa.bbb.ccc"; // JWT-shaped
const CA = "Mint222222222222222222222222222222222222222";
let n = 0;
const kp = (addr) => ({ publicKey: { toBase58: () => addr }, secretKey: new Uint8Array(64) });
const seen = { uploads: [], warmed: [], portal: null, selfHosted: false };

global.fetch = async (url, opts = {}) => {
  url = String(url);
  if (url.startsWith("https://uploads.pinata.cloud/v3/files")) {
    assert.equal(opts.headers.Authorization, "Bearer aaa.bbb.ccc");
    const file = opts.body.get("file");
    seen.uploads.push({ name: file.name, type: file.type, text: file.type === "application/json" ? await file.text() : null });
    return new Response(JSON.stringify({ data: { cid: `cid${seen.uploads.length}` } }), { status: 200 });
  }
  if (url.startsWith("https://ipfs.io/ipfs/")) {
    seen.warmed.push(url);
    return new Response("ok", { status: 200 });
  }
  throw new Error("unexpected fetch " + url);
};

mock.module("../src/image.js", { namedExports: { tokenImage: async () => ({ image: Buffer.from("png"), source: "ai" }) } });
mock.module("../src/crypto.js", { namedExports: { encrypt: () => "enc" } });
mock.module("../src/solana.js", {
  namedExports: {
    Keypair: { generate: () => (n++ === 0 ? kp(CA) : kp("Creator2222222222222222222222222222222222222")) },
    treasury: () => kp("Treasury222222222222222222222222222222222222"),
    withTreasuryLock: (fn) => fn(),
    balance: async () => 10_000_000_000n,
    transfer: async () => "fundsig",
    lamports: (s) => Math.round(s * 1e9),
    sol: (l) => Number(l) / 1e9,
    pumpPortalTx: async (body) => ((seen.portal = body), { sign() {} }),
    sendSigned: async () => "createsig",
  },
});
mock.module("../src/db.js", {
  namedExports: {
    insertLaunch: async () => 1,
    updateLaunch: async () => {},
    saveAsset: async () => (seen.selfHosted = true),
  },
});

const { launchToken } = await import("../src/launch.js");

test("with a Pinata JWT, image + metadata are pinned to IPFS, warmed, and used on-chain", async () => {
  await launchToken({
    name: "Huffy", ticker: "HUFFY", description: "angry", imagePrompt: "x",
    tweetId: "1", tweetUrl: "https://x.com/a/status/1", requester: { id: "9", username: "a" },
  });
  assert.equal(seen.selfHosted, false);
  assert.deepEqual(seen.uploads.map((u) => u.name), ["HUFFY.png", "HUFFY.json"]);
  assert.equal(JSON.parse(seen.uploads[1].text).image, "https://ipfs.io/ipfs/cid1");
  assert.equal(seen.portal.tokenMetadata.uri, "https://ipfs.io/ipfs/cid2");
  assert.deepEqual(seen.warmed.sort(), ["https://ipfs.io/ipfs/cid1", "https://ipfs.io/ipfs/cid2"]);
});
