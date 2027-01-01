// jobs/crypto.job.js

import axios from "axios";

import {
  getCoinGeckoConfig,
  coinGeckoHttpError,
} from "../config/coingecko.js";

import {
  saveCandles,
  getLatestCandle,
} from "../repositories/market-data.repository.js";

/**
 * Maximum historical coverage used when a series has
 * no existing data.
 */
const MAX_HISTORY_DAYS = 365;

/**
 * Supported crypto assets.
 */
const CRYPTO_ASSETS = [
  {
    symbol: "BTC",
    coinId: "bitcoin",
  },
  {
    symbol: "ETH",
    coinId: "ethereum",
  },
  {
    symbol: "XMR",
    coinId: "monero",
  },
];

/**
 * Quote currencies stored independently in Firebase.
 */
const CRYPTO_CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
];

/**
 * The scheduler runs every 30 minutes.
 *
 * A 20-minute minimum lookback provides overlap
 * when the latest stored point is recent.
 */
const LIVE_LOOKBACK_MINUTES = 20;

/**
 * Delay between CoinGecko series requests.
 */
const REQUEST_DELAY_MS = 1500;

/**
 * Maximum retry attempts for rate limiting
 * and transient server failures.
 */
const MAX_RETRIES = 3;

const MAX_RETRY_DELAY_MS = 60_000;

/* ============================================================================
   HELPERS
   ========================================================================== */

function normalizeCurrency(currency) {
  return String(currency || "")
    .trim()
    .toUpperCase();
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function getHttpStatus(error) {
  return (
    error?.response?.status ??
    error?.status ??
    null
  );
}

/**
 * Prefer CoinGecko's Retry-After header when available.
 * Otherwise use exponential backoff.
 */
function getRetryDelay(error, retryNumber) {
  const retryAfter =
    error?.response?.headers?.["retry-after"] ??
    error?.response?.headers?.["Retry-After"];

  if (retryAfter) {
    const seconds = Number(retryAfter);

    if (
      Number.isFinite(seconds) &&
      seconds >= 0
    ) {
      return Math.min(
        seconds * 1000,
        MAX_RETRY_DELAY_MS
      );
    }
  }

  return Math.min(
    2000 * Math.pow(2, retryNumber),
    MAX_RETRY_DELAY_MS
  );
}

/**
 * Fetch CoinGecko historical pricing data.
 *
 * CoinGecko returns:
 *
 * {
 *   prices: [[timestamp, price]],
 *   market_caps: [[timestamp, marketCap]],
 *   total_volumes: [[timestamp, volume]]
 * }
 *
 * Response timestamps are milliseconds.
 * Request timestamps are Unix seconds.
 */
async function fetchCoinGeckoHistory(
  coinId,
  currency,
  start,
  end
) {
  const normalizedCurrency =
    normalizeCurrency(currency);

  const params = {
    vs_currency: normalizedCurrency.toLowerCase(),
    from: Math.floor(start.getTime() / 1000),
    to: Math.floor(end.getTime() / 1000),
  };

  const { baseUrl, headers } =
    getCoinGeckoConfig();

  for (
    let retry = 0;
    retry <= MAX_RETRIES;
    retry++
  ) {
    try {
      const response = await axios.get(
        `${baseUrl}/coins/${coinId}/market_chart/range`,
        {
          params,
          headers,
          timeout: 15_000,
          maxRedirects: 0,
        }
      );

      return response.data;
    } catch (error) {
      const status = getHttpStatus(error);

      const retryable =
        status === 429 ||
        status >= 500;

      if (
        !retryable ||
        retry >= MAX_RETRIES
      ) {
        throw coinGeckoHttpError(
          status,
          error?.response?.data
        );
      }

      const delay = getRetryDelay(
        error,
        retry
      );

      console.warn(
        `[crypto] CoinGecko ${status} for ` +
        `${coinId}/${normalizedCurrency}. ` +
        `Retrying in ${delay}ms ` +
        `(attempt ${retry + 1}/${MAX_RETRIES})`
      );

      await sleep(delay);
    }
  }

  throw new Error(
    "CoinGecko request failed after retries"
  );
}

/**
 * Convert CoinGecko's parallel arrays into the
 * existing Firebase candle structure.
 *
 * Historical market-chart data is price-based
 * rather than true OHLC data.
 *
 * Therefore:
 *   open = high = low = close = price
 */
function normalizeCryptoCandles(
  symbol,
  currency,
  data
) {
  const prices = Array.isArray(data?.prices)
    ? data.prices
    : [];

  const marketCaps = Array.isArray(data?.market_caps)
    ? data.market_caps
    : [];

  const volumes = Array.isArray(data?.total_volumes)
    ? data.total_volumes
    : [];

  const marketCapMap = new Map();

  for (const entry of marketCaps) {
    if (!Array.isArray(entry)) {
      continue;
    }

    const timestamp = Number(entry[0]);
    const marketCap = Number(entry[1]);

    if (
      !Number.isFinite(timestamp) ||
      !Number.isFinite(marketCap)
    ) {
      continue;
    }

    marketCapMap.set(timestamp, marketCap);
  }

  const volumeMap = new Map();

  for (const entry of volumes) {
    if (!Array.isArray(entry)) {
      continue;
    }

    const timestamp = Number(entry[0]);
    const volume = Number(entry[1]);

    if (
      !Number.isFinite(timestamp) ||
      !Number.isFinite(volume)
    ) {
      continue;
    }

    volumeMap.set(timestamp, volume);
  }

  const unique = new Map();

  for (const entry of prices) {
    if (!Array.isArray(entry)) {
      continue;
    }

    const timestamp = Number(entry[0]);
    const price = Number(entry[1]);

    if (
      !Number.isFinite(timestamp) ||
      !Number.isFinite(price)
    ) {
      continue;
    }

    unique.set(timestamp, {
      symbol: String(symbol)
        .trim()
        .toUpperCase(),

      currency: normalizeCurrency(currency),

      timestamp,

      open: price,
      high: price,
      low: price,
      close: price,
      price,

      marketCap:
        marketCapMap.get(timestamp) ?? null,

      volume:
        volumeMap.get(timestamp) ?? null,
    });
  }

  return Array.from(unique.values()).sort(
    (a, b) => a.timestamp - b.timestamp
  );
}

/**
 * Calculate the start date for historical backfills.
 */
function historyStart(days) {
  const end = new Date();

  return new Date(
    end.getTime() -
      days * 24 * 60 * 60 * 1000
  );
}

/**
 * Format asset and currency names for logging.
 */
function seriesName(symbol, currency) {
  return (
    `${String(symbol).toUpperCase()}/` +
    `${normalizeCurrency(currency)}`
  );
}

/**
 * Pause between CoinGecko requests.
 */
async function waitBetweenRequests() {
  if (REQUEST_DELAY_MS > 0) {
    await sleep(REQUEST_DELAY_MS);
  }
}

/* ============================================================================
   HISTORICAL INGESTION
   ========================================================================== */

/**
 * Ingest historical data for one asset/currency series.
 */
export async function ingestCryptoHistory({
  symbol,
  coinId,
  currency,
  days = MAX_HISTORY_DAYS,
}) {
  const normalizedCurrency =
    normalizeCurrency(currency);

  const end = new Date();

  const safeDays = Math.min(
    Number(days) || MAX_HISTORY_DAYS,
    MAX_HISTORY_DAYS
  );

  const start = historyStart(safeDays);

  const name = seriesName(
    symbol,
    normalizedCurrency
  );

  console.log(
    `\n[crypto] Historical ${name}`
  );

  console.log(
    `  Range: ${start.toISOString()} → ${end.toISOString()}`
  );

  const data = await fetchCoinGeckoHistory(
    coinId,
    normalizedCurrency,
    start,
    end
  );

  const candles = normalizeCryptoCandles(
    symbol,
    normalizedCurrency,
    data
  );

  console.log(
    `  CoinGecko returned ${candles.length} price points`
  );

  if (candles.length === 0) {
    return {
      symbol,
      currency: normalizedCurrency,
      written: 0,
      total: 0,
    };
  }

  const result = await saveCandles(
    symbol,
    normalizedCurrency,
    candles
  );

  console.log(
    `  ✓ ${name}: ${result.written} written`
  );

  return {
    symbol,
    currency: normalizedCurrency,
    ...result,
  };
}

/* ============================================================================
   INCREMENTAL INGESTION
   ========================================================================== */

/**
 * Ingest only new pricing points for one series.
 *
 * Existing historical points are not rewritten
 * during normal incremental ingestion.
 */
export async function ingestCryptoAsset({
  symbol,
  coinId,
  currency,
  days,
}) {
  const normalizedCurrency =
    normalizeCurrency(currency);

  const name = seriesName(
    symbol,
    normalizedCurrency
  );

  console.log(
    `\n[crypto] Starting ${name} ingestion`
  );

  /**
   * Retrieve the latest stored timestamp independently
   * for each asset/currency combination.
   */
  const latest = await getLatestCandle(
    symbol,
    normalizedCurrency
  );

  const end = new Date();

  let start;

  if (latest?.timestamp) {
    /**
     * Start immediately after the last stored point.
     */
    start = new Date(
      Number(latest.timestamp) + 1
    );
  } else {
    /**
     * Only backfill when this particular series
     * does not contain existing data.
     */
    const historyDays =
      days ?? MAX_HISTORY_DAYS;

    start = historyStart(
      Math.min(historyDays, MAX_HISTORY_DAYS)
    );
  }

  /**
   * Provide a minimum live lookback when the latest
   * stored point is recent.
   *
   * Existing timestamps are filtered out below.
   */
  if (
    latest?.timestamp &&
    end.getTime() - start.getTime() <
      LIVE_LOOKBACK_MINUTES * 60 * 1000
  ) {
    start = new Date(
      end.getTime() -
        LIVE_LOOKBACK_MINUTES * 60 * 1000
    );
  }

  console.log(
    `  Range: ${start.toISOString()} → ${end.toISOString()}`
  );

  const data = await fetchCoinGeckoHistory(
    coinId,
    normalizedCurrency,
    start,
    end
  );

  const candles = normalizeCryptoCandles(
    symbol,
    normalizedCurrency,
    data
  );

  /**
   * Preserve historical data by accepting only
   * timestamps newer than the latest stored record.
   */
  const newCandles = latest?.timestamp
    ? candles.filter(
        (candle) =>
          candle.timestamp > Number(latest.timestamp)
      )
    : candles;

  console.log(
    `  CoinGecko returned ${candles.length} price points`
  );

  console.log(
    `  New price points: ${newCandles.length}`
  );

  if (newCandles.length === 0) {
    return {
      symbol,
      currency: normalizedCurrency,
      written: 0,
      total: 0,
    };
  }

  const result = await saveCandles(
    symbol,
    normalizedCurrency,
    newCandles
  );

  console.log(
    `  ✓ ${name}: ${result.written} written`
  );

  return {
    symbol,
    currency: normalizedCurrency,
    ...result,
  };
}

/* ============================================================================
   HISTORICAL BACKFILL IF NEEDED
   ========================================================================== */

/**
 * Check whether one asset/currency series
 * requires historical backfill.
 */
export async function ingestCryptoHistoryIfNeeded({
  symbol,
  coinId,
  currency,
  days = MAX_HISTORY_DAYS,
}) {
  const normalizedCurrency =
    normalizeCurrency(currency);

  const name = seriesName(
    symbol,
    normalizedCurrency
  );

  const latest = await getLatestCandle(
    symbol,
    normalizedCurrency
  );

  if (!latest) {
    console.log(
      `\n[crypto] ${name} has no stored data. Loading ${days} days.`
    );

    return ingestCryptoHistory({
      symbol,
      coinId,
      currency: normalizedCurrency,
      days,
    });
  }

  /**
   * Never automatically download historical data
   * again when the series already exists.
   */
  console.log(
    `\n[crypto] ${name} historical data already exists.`
  );

  console.log(
    `  Latest: ${new Date(
      Number(latest.timestamp)
    ).toISOString()}`
  );

  return {
    symbol,
    currency: normalizedCurrency,
    written: 0,
    total: 0,
    skipped: true,
  };
}

/* ============================================================================
   LIVE INGESTION
   ========================================================================== */

/**
 * Sequentially ingest all supported assets
 * and quote currencies.
 */
export async function ingestCrypto() {
  const results = [];

  for (const asset of CRYPTO_ASSETS) {
    for (const currency of CRYPTO_CURRENCIES) {
      try {
        const result = await ingestCryptoAsset({
          ...asset,
          currency,
        });

        results.push(result);
      } catch (error) {
        console.error(
          `[crypto] Failed ${seriesName(
            asset.symbol,
            currency
          )}:`,
          error?.message || error
        );

        /**
         * A failure for one pricing series must not
         * prevent other series from being attempted.
         */
        results.push({
          symbol: asset.symbol,
          currency: normalizeCurrency(currency),
          written: 0,
          total: 0,
          error: error?.message || String(error),
        });
      }

      /**
       * Preserve the existing delay following both
       * successful and failed requests.
       */
      await waitBetweenRequests();
    }
  }

  return results;
}

/* ============================================================================
   HISTORICAL BACKFILL
   ========================================================================== */

/**
 * Check historical coverage independently
 * for every supported pricing series.
 */
export async function backfillCrypto() {
  const results = [];

  for (const asset of CRYPTO_ASSETS) {
    for (const currency of CRYPTO_CURRENCIES) {
      try {
        const result =
          await ingestCryptoHistoryIfNeeded({
            ...asset,
            currency,
          });

        results.push(result);
      } catch (error) {
        console.error(
          `[crypto] Backfill failed ${seriesName(
            asset.symbol,
            currency
          )}:`,
          error?.message || error
        );

        results.push({
          symbol: asset.symbol,
          currency: normalizeCurrency(currency),
          written: 0,
          total: 0,
          error: error?.message || String(error),
        });
      }

      await waitBetweenRequests();
    }
  }

  return results;
}

/* ============================================================================
   EXPORTS
   ========================================================================== */

export {
  CRYPTO_ASSETS,
  CRYPTO_CURRENCIES,
  MAX_HISTORY_DAYS,
  LIVE_LOOKBACK_MINUTES,
  REQUEST_DELAY_MS,
  MAX_RETRIES,
};