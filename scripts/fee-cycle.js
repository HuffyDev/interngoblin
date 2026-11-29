// Run one claim -> sweep -> buyback cycle right now instead of waiting for the loop.
import { migrate } from "../src/db.js";
import { runFeeCycle } from "../src/fees.js";
await migrate();
await runFeeCycle();
process.exit(0);
