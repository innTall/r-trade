// netlify/functions/checkOrderStatus.js
import {createHmac} from "node:crypto";

const BINGX_GET_ORDER_URL =
  "https://open-api.bingx.com/openApi/swap/v2/trade/order";

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body)
  };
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

    const {symbol, orderId} = requestData || {};

    if (
      typeof symbol !== "string" ||
      !symbol.trim() ||
      (typeof orderId !== "string" && typeof orderId !== "number") ||
      !String(orderId).trim()
    ) {
      return jsonResponse(400, {
        error: "Both symbol and orderId are required to check order status"
      });
    }

    const paramsObj = {
      symbol: String(symbol).trim(),
      orderId: String(orderId).trim(),
      timestamp: String(Date.now())
    };

    const sortedKeys = Object.keys(paramsObj).sort();
    let signString = "";
    for (let i = 0; i < sortedKeys.length; i++) {
      if (i > 0) signString += "&";
      signString += sortedKeys[i] + "=" + paramsObj[sortedKeys[i]];
    }

    const signature = createHmac("sha256", secretKey)
      .update(signString)
      .digest("hex");

    let encodedParams = "";
    for (let i = 0; i < sortedKeys.length; i++) {
      if (i > 0) encodedParams += "&";
      const key = sortedKeys[i];
      encodedParams += key + "=" + encodeURIComponent(paramsObj[key]);
    }

    const url = `${BINGX_GET_ORDER_URL}?${encodedParams}&signature=${signature}`;

    const response = await fetch(url, {
      method: "GET",
      headers: {"X-BX-APIKEY": apiKey}
    });

    const rawText = await response.text();
    let result;
    try {
      result = JSON.parse(rawText);
    } catch {
      return jsonResponse(502, {
        success: false,
        found: false,
        error: "BingX API returned non-JSON response during order check"
      });
    }

    // Если BingX вернул ошибку (например, ордер не найден), сообщаем что ордер не подтверждён
    if (!response.ok || !result || (result.code !== 0 && result.code !== "0")) {
      return jsonResponse(200, {
        success: true,
        found: false,
        status: "NOT_FOUND",
        bingxCode: result?.code ?? response.status,
        error: result?.msg || "Order not found on BingX"
      });
    }

    const orderObj = result?.data?.order || result?.data || {};
    const status = String(orderObj.status || "UNKNOWN").toUpperCase();
    // Считаем ордер активным/принятым, если он стоит в стакане, частично или полностью исполнен
    const isAlive = ["NEW", "PARTIALLY_FILLED", "FILLED"].includes(status);

    return jsonResponse(200, {
      success: true,
      found: isAlive,
      status,
      order: orderObj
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
