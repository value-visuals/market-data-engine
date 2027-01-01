export function getCoinGeckoConfig(env = process.env) {
  const apiKey = (env.COINGECKO_API_KEY ?? "").trim();
  const headers = { accept: "application/json" };

  if (apiKey) {
    headers["x-cg-pro-api-key"] = apiKey;
    return { baseUrl: "https://pro-api.coingecko.com/api/v3", headers };
  }

  return { baseUrl: "https://api.coingecko.com/api/v3", headers };
}

export function coinGeckoHttpError(status, body) {
  const code = body?.status?.error_code ?? body?.error_code;
  const safeCode = /^\d{1,6}$/.test(String(code)) ? ` (CoinGecko code ${code})` : "";
  const safeStatus = Number.isInteger(status) ? `HTTP ${status}` : "request failed";
  return new Error(`CoinGecko ${safeStatus}${safeCode}`);
}