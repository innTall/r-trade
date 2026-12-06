<!--src/views/LongData.vue-->
<script setup>
import { ref } from "vue";
import { useTradeStore } from "../stores/store.js";
import { useTradeCalc } from "../composables/useTradeCalc.js";
import { sendTelegramMessage } from "../composables/useTelegram.js";
import { useBingxOrder } from "../composables/useBingxOrder.js";
import TradingViewChart from "@/components/TradingViewChart.vue";

const MIN_ORDER_NOTIONAL_USDT = 3;

const store = useTradeStore();
const { isLoading: isBingxLoading, sendOrderToBingx } = useBingxOrder();

const confirmedLongSymbol = ref("");
async function confirmLongSymbol() {
	const cleanSymbol = String(store.L_symbol ?? "").trim().toUpperCase();
	store.L_symbol = cleanSymbol;
	confirmedLongSymbol.value = cleanSymbol;
	if (cleanSymbol) {
		// Подтягиваем precision и minQty для выбранного символа
		await store.fetchContractSpecs(cleanSymbol);
	}
}

function handleSymbolClear() {
	store.L_symbol = "";
	confirmedLongSymbol.value = "";
}

const {
	L1,
	L_tp1Qty,
	L_remQty,
	L_qtyError,
	L2,
	L3,
	L5,
	L10,
	L11,
	L12,
	L13,
	L14,
	longMessage,
	longErrors,
	a4
} = useTradeCalc();

function parsePositiveNumber(value, label) {
	const text = String(value ?? "").trim();
	if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
		return { error: `${label} must be a valid positive number.` };
	}

	const number = Number(text);
	if (!Number.isFinite(number) || number <= 0) {
		return { error: `${label} must be a valid positive number.` };
	}

	return { value: number };
}

// Округляем цену до pricePrecision контракта через целые тики
function roundPriceToPrecision(price, pricePrecision) {
	const safePrecision =
		Number.isInteger(pricePrecision) && pricePrecision >= 0 ? pricePrecision : 2;
	const multiplier = Math.pow(10, safePrecision);
	return Number((Math.round(price * multiplier) / multiplier).toFixed(safePrecision));
}

function clearAllLong() {
	store.L_symbol = "";
	confirmedLongSymbol.value = "";
	store.L4 = 25;
	store.L6 = "";
	store.L7 = "";
	store.L8 = "";
	store.L9 = "";
	store.L_comment = "";
}

async function sendTelegram() {
	await sendTelegramMessage(longMessage.value);
}

// Запускаем отложенную проверку наличия ордера на бирже через 5 секунд
function scheduleOrderVerification(symbol, orderId, delayMs = 5000) {
	if (!symbol || !orderId) return;

	setTimeout(async () => {
		try {
			const resp = await fetch("/.netlify/functions/checkOrderStatus", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ symbol, orderId })
			});

			const checkData = await resp.json();

			if (!resp.ok || !checkData?.success || !checkData?.found) {
				const statusInfo = checkData?.status ? ` (${checkData.status})` : "";
				const reasonInfo = checkData?.error ? `: ${checkData.error}` : "";
				alert(
					`Warning: Order ${orderId} on ${symbol} is not active after 5s${statusInfo}${reasonInfo}. Please check BingX manually.`
				);
			}
		} catch (verifyErr) {
			// Ошибка сети при проверке не должна ломать интерфейс, но предупредим пользователя
			console.error("[OrderVerify] Failed to verify order after 5s:", verifyErr);
			alert(
				`Warning: Could not verify order ${orderId} on ${symbol} after 5s. Please check BingX manually.`
			);
		}
	}, delayMs);
}

async function sendBingx() {
	if (isBingxLoading.value) return;

	const symbol = String(store.L_symbol ?? "").trim().toUpperCase();
	if (!symbol) {
		alert("Please enter a symbol before sending to BingX.");
		return;
	}

	const leverageResult = parsePositiveNumber(store.L4, "Leverage");
	if (leverageResult.error) {
		alert(leverageResult.error);
		return;
	}

	const maxLeverage = Number(store.contractSpecs?.maxLeverage);
	if (Number.isFinite(maxLeverage) && maxLeverage > 0 && leverageResult.value > maxLeverage) {
		alert(`Leverage (${leverageResult.value}) exceeds contract max leverage (${maxLeverage}).`);
		return;
	}

	const entryPriceResult = parsePositiveNumber(store.L6, "Entry price");
	if (entryPriceResult.error) {
		alert(entryPriceResult.error);
		return;
	}

	const stopPriceResult = parsePositiveNumber(store.L7, "Stop Loss");
	if (stopPriceResult.error) {
		alert(stopPriceResult.error);
		return;
	}

	const tp1PriceResult = parsePositiveNumber(store.L8, "TP1");
	if (tp1PriceResult.error) {
		alert(tp1PriceResult.error);
		return;
	}

	const tp2PriceResult = parsePositiveNumber(store.L9, "TP2");
	if (tp2PriceResult.error) {
		alert(tp2PriceResult.error);
		return;
	}

	if (longErrors.value?.L6 || longErrors.value?.L7 || longErrors.value?.L8 || longErrors.value?.L9) {
		alert("Please check price inputs before submitting the order.");
		return;
	}

	// Округляем все цены по pricePrecision контракта и проверяем их порядок после округления
	const pricePrecision = Number(store.contractSpecs?.pricePrecision ?? 2);
	const entryPrice = roundPriceToPrecision(entryPriceResult.value, pricePrecision);
	const stopPrice = roundPriceToPrecision(stopPriceResult.value, pricePrecision);
	const tp1Price = roundPriceToPrecision(tp1PriceResult.value, pricePrecision);
	const tp2Price = roundPriceToPrecision(tp2PriceResult.value, pricePrecision);

	if (entryPrice <= 0 || stopPrice <= 0 || tp1Price <= 0 || tp2Price <= 0) {
		alert("Rounded prices must be greater than zero for this contract precision.");
		return;
	}

	if (stopPrice >= entryPrice) {
		alert("For a Long trade, Stop Loss must remain below the entry price after price rounding.");
		return;
	}

	if (tp1Price <= entryPrice) {
		alert("For a Long trade, TP1 must remain above the entry price after price rounding.");
		return;
	}

	if (tp2Price <= entryPrice || tp2Price <= tp1Price) {
		alert("For a Long trade, TP2 must remain above both entry price and TP1 after price rounding.");
		return;
	}

	if (L_qtyError.value) {
		alert(L_qtyError.value);
		return;
	}

	const totalQtyNum = Number(L1.value);
	const tp1QtyNum = Number(L_tp1Qty.value);
	const remQtyNum = Number(L_remQty.value);

	if (
		!Number.isFinite(totalQtyNum) ||
		totalQtyNum <= 0 ||
		!Number.isFinite(tp1QtyNum) ||
		tp1QtyNum <= 0 ||
		!Number.isFinite(remQtyNum) ||
		remQtyNum <= 0
	) {
		alert("Unable to calculate valid split quantities. Check trade parameters.");
		return;
	}

	const minQty = Number(store.contractSpecs?.tradeMinQuantity);
	if (Number.isFinite(minQty) && minQty > 0) {
		if (totalQtyNum < minQty) {
			alert(`Calculated volume (${totalQtyNum}) is below contract minimum (${minQty}).`);
			return;
		}
		if (tp1QtyNum < minQty || remQtyNum < minQty) {
			alert(`TP1 (${tp1QtyNum}) and TP2 remainder (${remQtyNum}) must each be at least contract minimum (${minQty}).`);
			return;
		}
	}

	// Проверяем минимальный номинал позиции в USDT
	const notionalUsdt = totalQtyNum * entryPrice;
	if (!Number.isFinite(notionalUsdt) || notionalUsdt < MIN_ORDER_NOTIONAL_USDT) {
		alert(
			`Position value (${notionalUsdt.toFixed(2)} USDT) is below minimum notional (${MIN_ORDER_NOTIONAL_USDT} USDT).`
		);
		return;
	}

	// Точность округления объема из спецификаций контракта (по умолчанию 3)
	const precision = store.contractSpecs?.quantityPrecision ?? 3;
	const quantity = totalQtyNum.toFixed(precision);
	const tp1Qty = tp1QtyNum.toFixed(precision);
	const remQty = remQtyNum.toFixed(precision);

	if (Number(quantity) <= 0 || Number(tp1Qty) <= 0 || Number(remQty) <= 0) {
		alert("Formatted order quantities are below the minimum supported value.");
		return;
	}

	const symbolFormatted = symbol.includes("-")
		? symbol
		: symbol.endsWith("USDT")
			? `${symbol.slice(0, -4)}-USDT`
			: `${symbol}-USDT`;

	const orderParams = {
		symbol: symbolFormatted,
		side: "BUY",
		price: entryPrice,
		quantity,
		tp1Qty,
		remQty,
		tp1Price,
		tp2Price,
		beDiff: store.beDiff,
		stopLoss: {
			stopPrice
		},
		takeProfit: {
			stopPrice: tp2Price
		}
	};

	const res = await sendOrderToBingx(orderParams);

	// Проверяем строгое подтверждение размещения ордера со стороны бэкенда и биржи
	const isOrderConfirmed = Boolean(res && res.success === true);

	if (isOrderConfirmed) {
		try {
			// Отправляем уведомление в Telegram только после подтверждения ордера биржей
			await sendTelegramMessage(longMessage.value);
		} catch (tgError) {
			// Ошибка отправки в Telegram не должна отменять факт размещения ордера на BingX
			console.error("Telegram notification failed:", tgError);
		}

		// Проверяем через 5 секунд, что ордер действительно остался на бирже
		if (res.orderId) {
			scheduleOrderVerification(orderParams.symbol, res.orderId, 5000);
		}

		const orderInfo = res.orderId ? ` (ID: ${res.orderId})` : "";
		alert(`LimitOrder + SL + TP1 + TP2 placed on BingX${orderInfo}!`);
	} else {
		const codePart = res?.bingxCode ? `[${res.bingxCode}] ` : "";
		const errorText = res?.error || "Order was rejected by BingX or confirmation failed.";
		alert(`BingX order failed ${codePart}${errorText}`);
	}
}

async function sendArchive() {
	// Archive logic
}
</script>

<template>
	<div class="flex flex-col h-full p-4 text-gray-100">
		<!-- Header -->
		<div class="flex items-center justify-between mb-4">
			<h2 class="text-xl font-bold text-green-400">Long Trade</h2>
			<div class="flex gap-6">
				<!-- Telegram -->
				<button @click="sendTelegram" class="w-6 h-6 disabled:cursor-not-allowed disabled:opacity-40">
					<img src="/logo/telegram.png" alt="Telegram" class="w-6 h-6 object-contain" />
				</button>

				<!-- BingX -->
				<button @click="sendBingx" :disabled="isBingxLoading"
					class="w-6 h-6 disabled:cursor-not-allowed disabled:opacity-40">
					<img src="/logo/bingx.png" alt="BingX" class="w-6 h-6 object-contain" />
				</button>

				<!-- Archive -->
				<button @click="sendArchive" class="w-6 h-6 disabled:cursor-not-allowed disabled:opacity-40">
					<img src="/logo/archive.png" alt="Archive" class="w-6 h-6 object-contain" />
				</button>

				<button @click="clearAllLong" class="px-3 py-1 text-sm bg-gray-700 hover:bg-gray-600 rounded-lg">
					All 🧹
				</button>
			</div>
		</div>

		<!-- Input panel -->
		<div class="grid grid-cols-2 gap-4">
			<!-- Left column -->
			<div class="space-y-2">
				<!-- TP2 -->
				<div class="relative">
					<input v-model.number="store.L9" type="number" placeholder="TP2" class="w-full rounded-md bg-gray-800 border px-3 py-2 text-green-400 pr-8
                   focus:outline-none focus:ring-2 focus:ring-green-500"
						:class="longErrors.L9 ? 'border-red-500' : 'border-gray-600'" />
					<button v-if="store.L9 !== ''" @click="store.L9 = ''"
						class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white">
						🧹
					</button>
				</div>

				<!-- TP1 -->
				<div class="relative">
					<input v-model.number="store.L8" type="number" placeholder="TP1" class="w-full rounded-md bg-gray-800 border px-3 py-2 text-green-400 pr-8
                   focus:outline-none focus:ring-2 focus:ring-green-500"
						:class="longErrors.L8 ? 'border-red-500' : 'border-gray-600'" />
					<button v-if="store.L8 !== ''" @click="store.L8 = ''"
						class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white">
						🧹
					</button>
				</div>

				<!-- Buy -->
				<div class="relative">
					<input v-model.number="store.L6" type="number" placeholder="Buy" class="w-full rounded-md bg-gray-800 border border-gray-600 px-3 py-2 text-blue-400 pr-8
                   focus:outline-none focus:ring-2 focus:ring-blue-500" />
					<button v-if="store.L6 !== ''" @click="store.L6 = ''"
						class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white">
						🧹
					</button>
				</div>

				<!-- SL -->
				<div class="relative">
					<input v-model.number="store.L7" type="number" placeholder="SL" class="w-full rounded-md bg-gray-800 border px-3 py-2 text-red-400 pr-8
                   focus:outline-none focus:ring-2 focus:ring-red-500"
						:class="longErrors.L7 ? 'border-red-500' : 'border-gray-600'" />
					<button v-if="store.L7 !== ''" @click="store.L7 = ''"
						class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white">
						🧹
					</button>
				</div>
			</div>

			<!-- Right column -->
			<div class="space-y-2">
				<!-- Symbol -->
				<div class="relative">
					<input v-model="store.L_symbol" type="text" placeholder="SYMBOL" class="w-full rounded-md bg-gray-800 border border-gray-600 px-3 py-2 pr-8
           focus:outline-none focus:ring-2 focus:ring-indigo-500"
						@input="store.L_symbol = store.L_symbol.toUpperCase()" @blur="confirmLongSymbol" />
					<button v-if="store.L_symbol !== ''" @click="handleSymbolClear"
						class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white">
						🧹
					</button>
				</div>

				<!-- Leverage -->
				<input v-model.number="store.L4" type="number" placeholder="Leverage" class="w-full rounded-md bg-gray-800 border border-gray-600 px-3 py-2
                 focus:outline-none focus:ring-2 focus:ring-indigo-500" />

				<!-- Calculated values -->
				<div class="text-center space-y-1">
					<p class="text-sm font-bold">Margin - <span class="text-white">{{ L5 }}</span> $</p>
					<p class="text-sm font-bold">Sum - <span class="text-white">{{ L2 }}</span> $</p>
					<p class="text-sm font-bold text-green-400">Profit - {{ L10 }} $</p>
					<p class="text-sm font-bold text-red-400">Loss - {{ a4 }} $</p>
				</div>
			</div>
		</div>

		<!-- Data row -->
		<div class="flex mt-4 text-gray-400 text-sm gap-2">
			<p>*TP1_{{ L12 }}%</p>
			<p>*TP2_{{ L13 }}%</p>
			<p>*SL_{{ L14 }}%</p>
			<p>*xMax_{{ L3 }}</p>
			<p>*RR_{{ L11 }}</p>
		</div>

		<!-- Comment / Notes -->
		<input v-model="store.L_comment" type="text" placeholder="Entry model..." class="w-full mt-3 p-2 rounded-md bg-gray-800 border border-gray-600 text-gray-200
             focus:outline-none focus:ring-2 focus:ring-yellow-500" />

		<!-- Chart fills remaining space -->
		<div class="flex-1 min-h-0 mb-12 mt-2">
			<TradingViewChart v-if="confirmedLongSymbol" :key="confirmedLongSymbol"
				:symbol="`BINGX:${confirmedLongSymbol}USDT.P`" class="w-full h-full" />
		</div>
	</div>
</template>
<style scoped></style>