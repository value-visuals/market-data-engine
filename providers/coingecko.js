import {
  getCoinGeckoConfig,
  coinGeckoHttpError,
} from "../config/coingecko.js";

async function get(path, params = {}) {
  const { baseUrl, headers } = getCoinGeckoConfig();

  const url = new URL(`${baseUrl}${path}`);

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, value);
    }
  });

  let response;

  try {
    response = await fetch(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw coinGeckoHttpError();
  }

  const text = await response.text();

  if (!response.ok) {
    let body;

    try {
      body = JSON.parse(text);
    } catch {
      // Do not expose raw provider responses.
    }

    throw coinGeckoHttpError(response.status, body);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error("CoinGecko returned invalid JSON");
  }
}

export async function getMarketChart({
  coinId,
  vsCurrency = "usd",
  from,
  to,
}) {
  return get(`/coins/${coinId}/market_chart/range`, {
    vs_currency: vsCurrency,
    from,
    to,
  });
}

export async function getSimplePrice({
  coinIds,
  vsCurrency = "usd",
}) {
  return get("/simple/price", {
    ids: coinIds.join(","),
    vs_currencies: vsCurrency,
    include_market_cap: "true",
    include_24hr_vol: "true",
    include_24hr_change: "true",
  });
}

export default {
  getMarketChart,
  getSimplePrice,
};