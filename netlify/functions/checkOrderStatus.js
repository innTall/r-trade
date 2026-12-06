// netlify/functions/checkOrderStatus.js
import {createHmac} from "node:crypto";

const BINGX_BASE_URL = "https://open-api.bingx.com";
const BINGX_GET_ORDER_URL = `${BINGX_BASE_URL}/openApi/swap/v2/trade/order`;
const BINGX_OPEN_ORDERS_URL = `${BINGX_BASE_URL}/openApi/swap/v2/trade/openOrders`;
const BINGX_ALL_ORDERS_URL = `${BINGX_BASE_URL}/openApi/swap/v2/trade/allOrders`;

const ALIVE_STATUSES = new Set(["NEW", "PARTIALLY_FILLED", "FILLED"]);

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body)
  };
}

function signRequest(secretKey, params) {
  const sortedKeys = Object.keys(params).sort();
  let signString = "";
  for (let i = 0; i < sortedKeys.length; i++) {
    if (i > 0) signString += "&";
    signString += `${sortedKeys[i]}=${params[sortedKeys[i]]}`;
  }
  return createHmac("sha256", secretKey).update(signString).digest("hex");
}

async function signedGet(endpointUrl, apiKey, secretKey, extraParams = {}) {
  const paramsObj = {
    ...extraParams,
    timestamp: String(Date.now())
  };

  const sortedKeys = Object.keys(paramsObj).sort();
  let signString = "";
  for (let i = 0; i < sortedKeys.length; i++) {
    if (i > 0) signString += "&";
    signString += `${sortedKeys[i]}=${paramsObj[sortedKeys[i]]}`;
  }

  const signature = createHmac("sha256", secretKey)
    .update(signString)
    .digest("hex");

  let encodedParams = "";
  for (let i = 0; i < sortedKeys.length; i++) {
    if (i > 0) encodedParams += "&";
    const key = sortedKeys[i];
    encodedParams += `${key}=${encodeURIComponent(paramsObj[key])}`;
  }

  const url = `${endpointUrl}?${encodedParams}&signature=${signature}`;
  const response = await fetch(url, {
    method: "GET",
    headers: {"X-BX-APIKEY": apiKey}
  });

  const rawText = await response.text();
  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = null;
  }

  return {
    httpOk: response.ok,
    statusCode: response.status,
    parsed,
    rawText
  };
}

function extractOrdersList(payload) {
  if (!payload || typeof payload !== "object") return [];
  if (Array.isArray(payload.data?.orders)) return payload.data.orders;
  if (Array.isArray(payload.data)) return payload.data;
  return [];
}

function matchOrder(orders, targetOrderId, targetClientOrderId) {
  const idStr = targetOrderId != null ? String(targetOrderId).trim() : "";
  const clientIdStr =
    targetClientOrderId != null ? String(targetClientOrderId).trim() : "";

  return orders.find((o) => {
    if (!o || typeof o !== "object") return false;
    const byId =
      idStr &&
      (String(o.orderId ?? "") === idStr || String(o.id ?? "") === idStr);
    const byClientId =
      clientIdStr && String(o.clientOrderId ?? "") === clientIdStr;
    return byId || byClientId;
  });
}

export async function handler(event) {
  try {
    if (event.httpMethod !== "POST") {
      return jsonResponse(405, {error: "Method not allowed"});
    }

    const apiKey = process.env.BINGX_API_KEY;
    const secretKey = process.env.BINGX_API_SECRET;

    if (!apiKey || !secretKey) {
      return jsonResponse(500, {
        error: "BingX API credentials are not configured in environment"
      });
    }

    let requestData;
    try {
      requestData = JSON.parse(event.body || "{}");
    } catch (parseErr) {
      return jsonResponse(400, {
        error: "Invalid JSON in request body",
        details: parseErr.message
      });
    }

    const {symbol, orderId, clientOrderId} = requestData || {};
    const cleanSymbol = typeof symbol === "string" ? symbol.trim() : "";
    const cleanOrderId =
      orderId !== undefined && orderId !== null ? String(orderId).trim() : "";
    const cleanClientOrderId =
      typeof clientOrderId === "string" ? clientOrderId.trim() : "";

    if (!cleanSymbol || (!cleanOrderId && !cleanClientOrderId)) {
      return jsonResponse(400, {
        error:
          "Symbol and at least orderId or clientOrderId are required to check order status"
      });
    }

    // 1. Пробуем прямой запрос по orderId, если он передан
    if (cleanOrderId) {
      const directResp = await signedGet(
        BINGX_GET_ORDER_URL,
        apiKey,
        secretKey,
        {
          symbol: cleanSymbol,
          orderId: cleanOrderId
        }
      );

      if (directResp.parsed === null) {
        return jsonResponse(502, {
          success: false,
          found: false,
          error: "BingX API returned non-JSON response during order check"
        });
      }

      const result = directResp.parsed;
      const codeOk =
        directResp.httpOk &&
        result &&
        (result.code === 0 || result.code === "0");

      if (codeOk) {
        const orderObj = result?.data?.order || result?.data || {};
        const status = String(orderObj.status || "UNKNOWN").toUpperCase();
        const isAlive = ALIVE_STATUSES.has(status);

        if (isAlive) {
          return jsonResponse(200, {
            success: true,
            found: true,
            status,
            order: orderObj
          });
        }
      }
    }

    // 2. Запасная проверка через открытые ордера (избегаем ложных NOT_FOUND при задержке индексации)
    const openResp = await signedGet(BINGX_OPEN_ORDERS_URL, apiKey, secretKey, {
      symbol: cleanSymbol
    });

    if (
      openResp.httpOk &&
      openResp.parsed &&
      (openResp.parsed.code === 0 || openResp.parsed.code === "0")
    ) {
      const openOrders = extractOrdersList(openResp.parsed);
      const foundOpen = matchOrder(
        openOrders,
        cleanOrderId,
        cleanClientOrderId
      );
      if (foundOpen) {
        const status = String(foundOpen.status || "NEW").toUpperCase();
        return jsonResponse(200, {
          success: true,
          found: true,
          status,
          order: foundOpen
        });
      }
    }

    // 3. Дополнительная проверка в истории ордеров (на случай мгновенного исполнения или заполнения)
    const historyResp = await signedGet(
      BINGX_ALL_ORDERS_URL,
      apiKey,
      secretKey,
      {symbol: cleanSymbol, limit: 20}
    );

    if (
      historyResp.httpOk &&
      historyResp.parsed &&
      (historyResp.parsed.code === 0 || historyResp.parsed.code === "0")
    ) {
      const historyOrders = extractOrdersList(historyResp.parsed);
      const foundHistory = matchOrder(
        historyOrders,
        cleanOrderId,
        cleanClientOrderId
      );
      if (foundHistory) {
        const status = String(foundHistory.status || "UNKNOWN").toUpperCase();
        return jsonResponse(200, {
          success: true,
          found: ALIVE_STATUSES.has(status),
          status,
          order: foundHistory
        });
      }
    }

    return jsonResponse(200, {
      success: true,
      found: false,
      status: "NOT_FOUND",
      error: "Order not found in active or recent orders on BingX"
    });
  } catch (err) {
    console.error("[checkOrderStatus] Error checking order status:", err);
    return jsonResponse(500, {
      success: false,
      found: false,
      error: "Failed to verify order status on BingX",
      details: err.message
    });
  }
}
