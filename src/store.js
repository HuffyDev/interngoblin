// Tiny JSON-file store. Good enough for one bot process; swap for Postgres later if needed.
import fs from "node:fs";
import path from "node:path";

const FILE = path.resolve("data/state.json");

const empty = () => ({ sinceId: null, processed: [], launches: [] });

let state = load();

function load() {
  try {
    return { ...empty(), ...JSON.parse(fs.readFileSync(FILE, "utf8")) };
  } catch {
    return empty();
  }
}

function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, FILE);
}

export const store = {
  get sinceId() {
    return state.sinceId;
  },
  setSinceId(id) {
    state.sinceId = id;
    save();
  },
  isProcessed(tweetId) {
    return state.processed.includes(tweetId);
  },
  markProcessed(tweetId) {
    state.processed.push(tweetId);
    if (state.processed.length > 5000) state.processed = state.processed.slice(-2500);
    save();
  },
  addLaunch(launch) {
    state.launches.unshift(launch);
    save();
  },
  recentLaunches(limit = 30) {
    return state.launches.slice(0, limit);
  },
  launchesSince(ms) {
    return state.launches.filter((l) => Date.parse(l.createdAt) >= ms);
  },
  lastLaunchBy(userId) {
    return state.launches.find((l) => l.requester?.id === userId);
  },
  get totalLaunches() {
    return state.launches.length;
  },
};
