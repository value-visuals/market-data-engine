import "dotenv/config";
import { ingestCrypto, backfillCrypto } from "./jobs/crypto.job.js";
import { ingestMetals, backfillMetals } from "./jobs/metals.job.js";
import { startAssetMarketCapScheduler } from "./jobs/assetmarketcap.job.js";

const CRYPTO_INTERVAL_MS = (process.env.COINGECKO_API_KEY?.trim() ? 5 : 30) * 60 * 1000;
const METALS_INTERVAL_MS = 30 * 60 * 1000;

async function runBackfill() {
  const startedAt = Date.now();
  console.log("\n[backfill] Checking history...");

  try {
    await backfillCrypto();
    await backfillMetals();
    console.log(`[backfill] Complete in ${((Date.now() - startedAt) / 1000).toFixed(2)}s`);
    return true;
  } catch (error) {
    console.error("[backfill] Failed:", error?.message || String(error));
    return false;
  }
}

function startIngestionScheduler(name, intervalMs, ingest) {
  let running = false;

  async function run() {
    if (running) {
      console.log(`[scheduler:${name}] Previous ingestion still running; skipping.`);
      return;
    }

    running = true;
    const startedAt = Date.now();

    try {
      console.log(`[scheduler:${name}] Ingestion started: ${new Date().toISOString()}`);
      await ingest();
      console.log(`[scheduler:${name}] Complete in ${((Date.now() - startedAt) / 1000).toFixed(2)}s`);
    } catch (error) {
      console.error(`[scheduler:${name}] Ingestion failed:`, error?.message || String(error));
    } finally {
      running = false;
    }
  }

  console.log(`[scheduler:${name}] Interval: ${intervalMs / 1000}s`);
  void run();
  setInterval(() => void run(), intervalMs);
}

async function start() {
  console.log("[scheduler] Market Data Engine");

  startAssetMarketCapScheduler();

  if (!(await runBackfill())) {
    console.error("[scheduler] Backfill failed. Live ingestion stopped.");
    return;
  }

  startIngestionScheduler("crypto", CRYPTO_INTERVAL_MS, ingestCrypto);
  startIngestionScheduler("metals", METALS_INTERVAL_MS, ingestMetals);
}

start().catch((error) => {
  console.error("[fatal] Startup error:", error?.message || String(error));
  process.exitCode = 1;
});