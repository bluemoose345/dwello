/**
 * Dwello background worker: a separate Node process from the web app.
 * Processes the transactional outbox; scheduled jobs and email delivery are
 * added in later phases. Run with `npm run worker` (needs DATABASE_URL whose
 * login may SET ROLE dwello_worker; see docs/runbooks/database.md).
 */
import { closeDatabase, getDatabase } from "../server/db/client";
import { processBatch } from "./outbox";

const IDLE_DELAY_MS = Number(process.env.WORKER_POLL_INTERVAL_MS ?? 5000);
let stopping = false;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  const database = getDatabase();
  console.log(JSON.stringify({ level: "info", message: "worker started" }));
  while (!stopping) {
    try {
      const result = await processBatch(database);
      if (result.leased > 0) console.log(JSON.stringify({ level: "info", message: "batch processed", ...result }));
      if (result.leased === 0) await sleep(IDLE_DELAY_MS);
    } catch (error) {
      console.error(JSON.stringify({ level: "error", message: "batch failed", error: String(error) }));
      await sleep(IDLE_DELAY_MS);
    }
  }
  await closeDatabase();
  console.log(JSON.stringify({ level: "info", message: "worker stopped" }));
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopping = true;
  });
}

run().catch((error) => {
  console.error(JSON.stringify({ level: "error", message: "worker crashed", error: String(error) }));
  process.exit(1);
});
