// netlify/functions/placeBingxBuy.js
import {createHmac, randomBytes} from "node:crypto";

const BINGX_ORDER_URL =
  "https://open-api.bingx.com/openApi/swap/v2/trade/order";
const MIN_ORDER_NOTIONAL_USDT = 3;

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body)
  };
}

function parsePositiveNumber(value) {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    (typeof value === "string" &&
      !/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()))
  ) {
    return null;
  }

  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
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

    if (
      !requestData ||
      typeof requestData !== "object" ||
      Array.isArray(requestData)
    ) {
      return jsonResponse(400, {error: "Request body must be a JSON object"});
    }

    const {
      symbol,
      side,
      price,
      quantity,
      tp1Qty,
      remQty,
      tp1Price,
      tp2Price,
      stopLoss,
      takeProfit,
      beDiff
    } = requestData;

    const parsedPrice = parsePositiveNumber(price);
    const parsedQuantity = parsePositiveNumber(quantity);

    if (
      typeof symbol !== "string" ||
      !symbol.trim() ||
      typeof side !== "string" ||
      !["BUY", "SELL"].includes(side) ||
      parsedPrice === null ||
      parsedQuantity === null
    ) {
      return jsonResponse(400, {
        error:
          "Order requires a valid symbol, side, positive price, and positive quantity"
      });
    }

    const notionalUsdt = parsedPrice * parsedQuantity;
    if (
      !Number.isFinite(notionalUsdt) ||
      notionalUsdt < MIN_ORDER_NOTIONAL_USDT
    ) {
      return jsonResponse(400, {
        error: `Order notional (${notionalUsdt.toFixed(2)} USDT) is below minimum (${MIN_ORDER_NOTIONAL_USDT} USDT)`
      });
    }

    let validatedStopLoss = null;
    if (stopLoss !== undefined && stopLoss !== null) {
      const stopPrice = parsePositiveNumber(stopLoss.stopPrice);
      if (stopPrice === null) {
        return jsonResponse(400, {
          error: "Stop Loss stopPrice must be a valid positive number"
        });
      }
      if (
        (side === "BUY" && stopPrice >= parsedPrice) ||
        (side === "SELL" && stopPrice <= parsedPrice)
      ) {
        return jsonResponse(400, {
          error:
            "Stop Loss stopPrice has invalid direction relative to entry price"
        });
      }
      validatedStopLoss = {stopPrice};
    }

    let validatedTakeProfit = null;
    if (takeProfit !== undefined && takeProfit !== null) {
      const stopPrice = parsePositiveNumber(takeProfit.stopPrice);
      if (stopPrice === null) {
        return jsonResponse(400, {
          error: "Take Profit stopPrice must be a valid positive number"
        });
      }
      if (
        (side === "BUY" && stopPrice <= parsedPrice) ||
        (side === "SELL" && stopPrice >= parsedPrice)
      ) {
        return jsonResponse(400, {
          error:
            "Take Profit stopPrice has invalid direction relative to entry price"
        });
      }
      validatedTakeProfit = {stopPrice};
    }

    const timestamp = Date.now();
    // Короткий случайный суффикс гарантирует уникальность при повторных отправках
    const uniqueSuffix = `${timestamp.toString().slice(-6)}_${randomBytes(2).toString("hex")}`;

    const paramsObj = {
      symbol: String(symbol),
      side: String(side),
      positionSide: "BOTH",
      type: "LIMIT",
      price: String(price),
      quantity: String(quantity),
      timeInForce: "GTC",
      timestamp: String(timestamp)
    };

    // Кодируем параметры TP1 и уникальный суффикс в clientOrderId, чтобы избежать дублей
    if (tp1Price && tp1Qty) {
      const currentBeDiff = beDiff !== undefined ? beDiff : 0.2;
      paramsObj.clientOrderId = `TP1_${tp1Price}_${tp1Qty}_${currentBeDiff}_${uniqueSuffix}`;
    } else {
      paramsObj.clientOrderId = `ORD_${uniqueSuffix}`;
    }

    if (validatedStopLoss) {
      paramsObj.stopLoss = JSON.stringify({
        type: "STOP_MARKET",
        stopPrice: Number(validatedStopLoss.stopPrice),
        price: 0
      });
    }

    if (validatedTakeProfit) {
      paramsObj.takeProfit = JSON.stringify({
        type: "TAKE_PROFIT_MARKET",
        stopPrice: Number(validatedTakeProfit.stopPrice),
        price: 0
      });
    }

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

    const url = `${BINGX_ORDER_URL}?${encodedParams}&signature=${signature}`;

    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {"X-BX-APIKEY": apiKey}
      });
    } catch (fetchErr) {
      console.error(
        "[placeBingxBuy] Network error calling BingX:",
        fetchErr.message
      );
      return jsonResponse(502, {
        error: "Unable to reach the BingX API",
        details: fetchErr.message
      });
    }

    let rawText = "";
    let result;
    try {
      rawText = await response.text();
      result = JSON.parse(rawText);
    } catch (jsonErr) {
      console.error("[placeBingxBuy] Non-JSON response from BingX:", {
        status: response.status,
        rawText
      });
      return jsonResponse(502, {error: "BingX API returned non-JSON response"});
    }

    const orderId =
      result?.data?.order?.orderId ?? result?.data?.orderId ?? null;

    if (!response.ok || !result || (result.code !== 0 && result.code !== "0")) {
      console.error(
        "[placeBingxBuy] BingX rejected order:",
        JSON.stringify(result)
      );
      return jsonResponse(200, {
        success: false,
        error:
          result?.msg || result?.message || "BingX API reported an order error",
        bingxCode: result?.code ?? response.status
      });
    }

    return jsonResponse(200, {
      success: true,
      orderId,
      clientOrderId: paramsObj.clientOrderId,
      data: result.data,
      receivedAt: new Date().toISOString()
    });
  } catch (err) {
    console.error("[placeBingxBuy] Unhandled function error:", err);
    return jsonResponse(500, {
      success: false,
      error: "Internal server error in Netlify function",
      details: err.message
    });
  }
}
