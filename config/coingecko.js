export function getCoinGeckoConfig(env = process.env) {
  const tier = (env.COINGECKO_API_TIER ?? "demo")
    .trim()
    .toLowerCase();

  const apiKey = (env.COINGECKO_API_KEY ?? "").trim();

  const headers = {
    accept: "application/json",
  };

  if (tier === "pro") {
    if (!apiKey) {
      throw new Error(
        "COINGECKO_API_KEY is required in pro mode"
      );
    }

    headers["x-cg-pro-api-key"] = apiKey;

    return {
      baseUrl: "https://pro-api.coingecko.com/api/v3",
      headers,
    };
  }

  if (tier === "demo") {
    if (apiKey) {
      headers["x-cg-demo-api-key"] = apiKey;
    }

    return {
      baseUrl: "https://api.coingecko.com/api/v3",
      headers,
    };
  }

  throw new Error(
    "COINGECKO_API_TIER must be demo or pro"
  );
}

/**
 * Return sanitized CoinGecko errors without exposing
 * API keys, request headers, or raw response bodies.
 */
export function coinGeckoHttpError(status, body) {
  const code =
    body?.status?.error_code ??
    body?.error_code;

  const safeCode = /^\d{1,6}$/.test(String(code))
    ? ` (CoinGecko code ${code})`
    : "";

  const safeStatus = Number.isInteger(status)
    ? `HTTP ${status}`
    : "request failed";

  return new Error(
    `CoinGecko ${safeStatus}${safeCode}`
  );
}