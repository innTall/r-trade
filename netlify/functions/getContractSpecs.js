// netlify/functions/getContractSpecs.js
function normalizeSwapSymbol(symbol) {
  const clean = String(symbol ?? "")
    .trim()
    .toUpperCase();
  if (!clean) return "";
  if (clean.includes("-")) return clean;
  if (clean.endsWith("USDT")) return `${clean.slice(0, -4)}-USDT`;
  return `${clean}-USDT`;
}

export async function handler(event) {
  const rawSymbol = event.queryStringParameters?.symbol;
  const symbol = normalizeSwapSymbol(rawSymbol);

  if (!symbol) {
    return {
      statusCode: 400,
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({error: "Symbol parameter is required"})
    };
  }

  try {
    const response = await fetch(
      "https://open-api.bingx.com/openApi/swap/v2/quote/contracts",
      {
        method: "GET",
        headers: {"Content-Type": "application/json"}
      }
    );

    const result = await response.json();

    if (result.code !== 0 || !result.data) {
      return {
        statusCode: 500,
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          error: "Failed to fetch contracts from BingX",
          details: result
        })
      };
    }

    const contracts = Array.isArray(result.data) ? result.data : [result.data];
    const contract = contracts.find(
      (c) => String(c.symbol ?? "").toUpperCase() === symbol
    );

    if (!contract) {
      return {
        statusCode: 404,
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({error: `Contract ${symbol} not found`})
      };
    }

    const spec = {
      symbol: contract.symbol,
      quantityPrecision: Number(contract.quantityPrecision) || 0,
      pricePrecision: Number(contract.pricePrecision) || 2,
      tradeMinQuantity: Number(contract.tradeMinQuantity) || 0.001,
      // Проверяем доступные поля лимита плеча в публичном ответе биржи
      maxLeverage:
        Number(contract.maxLeverage || contract.maxLongLeverage) || 125
    };

    return {
      statusCode: 200,
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(spec)
    };
  } catch (error) {
    console.error("[getContractSpecs] Error:", error);
    return {
      statusCode: 500,
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({error: error.message})
    };
  }
}
