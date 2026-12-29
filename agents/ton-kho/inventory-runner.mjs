import { GoogleGenAI } from '@google/genai';
import { fetchErpInventory } from './fetch-erp-inventory.mjs';
import { escapeHtml, sendTelegramMessage } from '../../lib/telegram.mjs';
import { getVietnamDate, getVietnamTimestamp } from '../../lib/date-vn.mjs';
import { saveDashboardJson, shouldSendTelegram } from '../../lib/dashboard-json.mjs';

const DEFAULT_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/15uI4WSki80SyUzbcO3ozGJBYL98lEh-NAe3_RkK6uVM/edit';

function splitModelAndStorage(rawModel = '') {
  const s = String(rawModel || '').trim();
  const m = s.match(/^(.*?)\s+(\d+\s*GB\s*\+\s*\d+\s*(?:GB|TB)|\d+\s*(?:GB|TB))$/i);
  if (m) {
    return { modelName: m[1].trim(), storage: m[2].replace(/\s+/g, '').toUpperCase() };
  }
  return { modelName: s, storage: '' };
}

function aggregateInventory(raw) {
  const stores = raw.stores || [];
  let totalStock = 0;
  let totalInTransit = 0;
  let totalAvgActivated7d = 0;

  const modelStockMap = new Map();
  const modelTransitMap = new Map();
  const storeModelMap = new Map();

  for (const s of stores) {
    totalStock += s.currentStock || 0;
    totalInTransit += s.inTransit || 0;
    totalAvgActivated7d += s.avgActivated7d || 0;

    for (const item of s.stockModels || []) {
      const key = item.model;
      const prev = modelStockMap.get(key) || { model: key, totalQty: 0, storeCount: 0, colors: {} };
      prev.totalQty += item.qty;
      prev.colors[item.color] = (prev.colors[item.color] || 0) + item.qty;
      modelStockMap.set(key, prev);

      const { modelName, storage } = splitModelAndStorage(item.model);
      const rowKey = `${s.storeName}|||${item.model}|||${item.color}`;
      const existing = storeModelMap.get(rowKey) || {
        storeName: s.storeName,
        model: modelName,
        storage,
        fullModel: item.model,
        color: item.color || 'Chưa rõ',
        stockQty: 0,
        inTransitQty: 0,
      };
      existing.stockQty += item.qty || 0;
      storeModelMap.set(rowKey, existing);
    }

    // Dem so shop dang ton tung model
    const uniqueModelsInStore = new Set((s.stockModels || []).map((x) => x.model));
    for (const m of uniqueModelsInStore) {
      const entry = modelStockMap.get(m);
      if (entry) entry.storeCount += 1;
    }

    for (const item of s.inTransitModels || []) {
      const key = item.model;
      const prev = modelTransitMap.get(key) || {
        model: key,
        totalQty: 0,
        stores: new Set(),
        colors: {},
      };
      prev.totalQty += item.qty;
      prev.stores.add(s.storeName);
      prev.colors[item.color] = (prev.colors[item.color] || 0) + item.qty;
      modelTransitMap.set(key, prev);

      const { modelName, storage } = splitModelAndStorage(item.model);
      const rowKey = `${s.storeName}|||${item.model}|||${item.color}`;
      const existing = storeModelMap.get(rowKey) || {
        storeName: s.storeName,
        model: modelName,
        storage,
        fullModel: item.model,
        color: item.color || 'Chưa rõ',
        stockQty: 0,
        inTransitQty: 0,
      };
      existing.inTransitQty += item.qty || 0;
      storeModelMap.set(rowKey, existing);
    }
  }

  const storeModelRows = Array.from(storeModelMap.values())
    .map((r) => ({ ...r, totalQty: r.stockQty + r.inTransitQty }))
    .sort(
      (a, b) =>
        a.storeName.localeCompare(b.storeName, 'vi') ||
        b.stockQty - a.stockQty ||
        a.model.localeCompare(b.model, 'vi') ||
        a.storage.localeCompare(b.storage, 'vi') ||
        a.color.localeCompare(b.color, 'vi')
    );

  const topModelsInStock = Array.from(modelStockMap.values())
    .sort((a, b) => b.totalQty - a.totalQty)
    .map((m) => ({
      model: m.model,
      totalQty: m.totalQty,
      storeCount: m.storeCount,
      colorBreakdown: Object.entries(m.colors)
        .map(([c, q]) => `${c}: ${q}`)
        .join(', '),
    }));

  const topModelsInTransit = Array.from(modelTransitMap.values())
    .sort((a, b) => b.totalQty - a.totalQty)
    .map((m) => ({
      model: m.model,
      totalQty: m.totalQty,
      storeCount: m.stores.size,
      storesList: Array.from(m.stores).join(' | '),
      colorBreakdown: Object.entries(m.colors)
        .map(([c, q]) => `${c}: ${q}`)
        .join(', '),
    }));

  // Sieu thi ban chay (co avgActivated7d > 0, sap xep theo toc do ban & so ngay ban du kien thap nhat)
  const fastSellingStores = [...stores]
    .filter((s) => (s.avgActivated7d || 0) > 0)
    .sort((a, b) => {
      if (b.avgActivated7d !== a.avgActivated7d) return b.avgActivated7d - a.avgActivated7d;
      return (a.estimatedDays ?? 9999) - (b.estimatedDays ?? 9999);
    });

  // Sieu thi ton it / can bo sung
  const lowStockStores = [...stores].sort((a, b) => a.currentStock - b.currentStock);

  return {
    updatedAt: getVietnamTimestamp(),
    reportDate: getVietnamDate(0),
    fromDate: raw.fromDate,
    toDate: raw.toDate,
    totals: {
      storeCount: stores.length,
      totalStock,
      totalInTransit,
      totalAvgActivated7d,
    },
    stores: [...stores].sort((a, b) => b.currentStock - a.currentStock),
    topModelsInStock,
    topModelsInTransit,
    fastSellingStores,
    lowStockStores,
    storeModelRows,
  };
}

async function generateInventoryAnalysis(summary) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return '';

  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  const prompt = `Bạn là Agent Tồn Kho hỗ trợ Sale OPPO Đồng Tháp.
Dưới đây là dữ liệu tồn kho ERP thực tế ngày ${summary.reportDate}:
${JSON.stringify(
  {
    totals: summary.totals,
    topStoresByStock: summary.stores.slice(0, 8).map((s) => ({
      store: s.storeName,
      stock: s.currentStock,
      inTransit: s.inTransit,
      avg7d: s.avgActivated7d,
      doi: s.estimatedDays,
    })),
    fastSellingStores: summary.fastSellingStores.slice(0, 6).map((s) => ({
      store: s.storeName,
      stock: s.currentStock,
      inTransit: s.inTransit,
      avg7d: s.avgActivated7d,
      doi: s.estimatedDays,
    })),
    topModelsInStock: summary.topModelsInStock.slice(0, 10),
    topModelsInTransit: summary.topModelsInTransit.slice(0, 10),
  },
  null,
  2
)}

Hãy viết 4-5 gạch đầu dòng NHẬN XÉT NGẮN GỌN (tiếng Việt, KHÔNG bịa số):
1. Đánh giá tổng quan tồn kho & hàng trên đường của các siêu thị.
2. Chỉ rõ siêu thị / model nào đang chạy nhanh (hoặc tồn thấp cần ưu tiên đẩy hàng).
3. Chỉ rõ model nào đang về nhiều nhất để chuẩn bị kế hoạch trưng bày / bán ra.
4. Gợi ý 1-2 hành động cụ thể sáng nay.
Chỉ dùng dấu gạch đầu dòng "• " và văn bản thuần.`;

  try {
    const res = await ai.models.generateContent({ model, contents: prompt });
    return (res.text || '').trim();
  } catch (err) {
    console.error('[Gemini Inventory] Loi phan tich:', err.message);
    return '';
  }
}

async function pushToGoogleSheet(summary) {
  const webhookUrl = (process.env.GOOGLE_SHEET_WEBHOOK_URL || '').trim();
  if (!webhookUrl) {
    console.warn('[Sheet] Chua cau hinh GOOGLE_SHEET_WEBHOOK_URL -> bo qua buoc do Sheet.');
    return { synced: false, reason: 'Chưa cấu hình GOOGLE_SHEET_WEBHOOK_URL' };
  }

  const payload = {
    secret: process.env.GOOGLE_SHEET_WEBHOOK_SECRET || '',
    updatedAt: summary.updatedAt,
    reportDate: summary.reportDate,
    fromDate: summary.fromDate,
    toDate: summary.toDate,
    totals: summary.totals,
    stores: summary.stores.map((s) => ({
      storeName: s.storeName,
      province: s.province,
      area: s.area,
      inTransit: s.inTransit,
      currentStock: s.currentStock,
      avgActivated7d: s.avgActivated7d,
      estimatedDays: s.estimatedDays ?? '',
    })),
    modelsInStock: summary.topModelsInStock,
    modelsInTransit: summary.topModelsInTransit,
    storeModelDetails: summary.storeModelRows,
  };

  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    redirect: 'follow',
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Google Sheet Webhook loi (${res.status}): ${text.slice(0, 200)}`);
  }
  console.log('[Sheet] Da do du lieu len Google Sheet thanh cong:', text.slice(0, 200));
  return { synced: true };
}

function buildTelegramSummary(summary, aiAnalysis, sheetStatus) {
  const sheetUrl = process.env.GOOGLE_SHEET_URL || DEFAULT_SHEET_URL;
  const { storeCount, totalStock, totalInTransit, totalAvgActivated7d } = summary.totals;

  const topStoresText = summary.stores
    .slice(0, 6)
    .map(
      (s, i) =>
        `  ${i + 1}. <b>${escapeHtml(s.storeName)}</b>: Tồn <b>${s.currentStock}</b> | Về: <b>${
          s.inTransit
        }</b> | TB 7N: ${s.avgActivated7d}/ngày`
    )
    .join('\n');

  const topTransitText =
    summary.topModelsInTransit.length > 0
      ? summary.topModelsInTransit
          .slice(0, 6)
          .map(
            (m, i) =>
              `  ${i + 1}. <b>${escapeHtml(m.model)}</b>: <b>${m.totalQty} máy</b> (${m.storeCount} shop)`
          )
          .join('\n')
      : '  <i>(Hiện chưa có hàng trên đường)</i>';

  const topModelsStockText =
    summary.topModelsInStock.length > 0
      ? summary.topModelsInStock
          .slice(0, 6)
          .map(
            (m, i) =>
              `  ${i + 1}. <b>${escapeHtml(m.model)}</b>: <b>${m.totalQty} máy</b> (${m.storeCount} shop)`
          )
          .join('\n')
      : '  <i>(Chưa có chi tiết model)</i>';

  const fastStoresText =
    summary.fastSellingStores.length > 0
      ? summary.fastSellingStores
          .slice(0, 5)
          .map(
            (s) =>
              `  • <b>${escapeHtml(s.storeName)}</b>: ${s.avgActivated7d} máy/ngày · Tồn ${
                s.currentStock
              } (dự kiến ${s.estimatedDays ?? '-'} ngày)`
          )
          .join('\n')
      : '  <i>(Chưa ghi nhận tốc độ activated 7 ngày)</i>';

  const sheetNote = sheetStatus.synced
    ? `✅ Đã đổ đầy đủ 3 tab vào Google Sheet!`
    : `⚠️ Chưa đổ Sheet (${escapeHtml(sheetStatus.reason || 'kiểm tra lại URL')})`;

  return [
    `📦 <b>[AGENT TỒN KHO] BÁO CÁO TỒN KHO ERP — 07H55 SÁNG</b>`,
    `📅 Cập nhật: <b>${escapeHtml(summary.updatedAt)}</b> (Kỳ: ${escapeHtml(summary.fromDate)} → ${escapeHtml(
      summary.toDate
    )})`,
    '',
    `📊 <b>TỔNG QUAN ${storeCount} SIÊU THỊ:</b>`,
    `• Tổng tồn kho hiện tại: <b>${totalStock} máy</b>`,
    `• Tổng hàng trên đường (đang về): <b>${totalInTransit} máy</b>`,
    `• Tổng tốc độ bán TB 7 ngày: <b>${totalAvgActivated7d} máy/ngày</b>`,
    '',
    `🚚 <b>MODEL ĐANG VỀ NHIỀU NHẤT:</b>`,
    topTransitText,
    '',
    `🔥 <b>SIÊU THỊ BÁN CHẠY (ACTIVATED TB 7 NGÀY):</b>`,
    fastStoresText,
    '',
    `📱 <b>TOP MODEL TỒN KHO NHIỀU NHẤT:</b>`,
    topModelsStockText,
    '',
    `🏬 <b>TOP SIÊU THỊ TỒN CAO NHẤT:</b>`,
    topStoresText,
    '',
    aiAnalysis ? `🤖 <b>Phân tích & Đề xuất:</b>\n${escapeHtml(aiAnalysis)}` : '',
    '',
    `📑 <b>Google Sheet tồn kho chi tiết:</b> ${sheetNote}`,
    `👉 <a href="${escapeHtml(sheetUrl)}">Mở Google Sheet: tồn kho Ai đỗ ra.</a>`,
  ]
    .filter(Boolean)
    .join('\n');
}

async function fetchErpWithRetry(maxAttempts = 2) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fetchErpInventory();
    } catch (err) {
      lastErr = err;
      console.warn(`[Agent Ton Kho] Lan thu ${attempt}/${maxAttempts} loi: ${err.message}`);
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }
  throw lastErr;
}

async function main() {
  console.log('[Agent Ton Kho] Bat dau quet ERP...');
  const raw = await fetchErpWithRetry(2);
  const summary = aggregateInventory(raw);

  const [aiAnalysis, sheetStatus] = await Promise.all([
    generateInventoryAnalysis(summary),
    pushToGoogleSheet(summary).catch((err) => {
      console.error('[Sheet] Loi do Sheet:', err.message);
      return { synced: false, reason: err.message };
    }),
  ]);

  saveDashboardJson('ton-kho.json', {
    agent: 'Agent Tồn Kho',
    updatedAt: summary.updatedAt,
    updatedAtIso: new Date().toISOString(),
    fromDate: summary.fromDate,
    toDate: summary.toDate,
    totals: summary.totals,
    stores: summary.stores.map(({ stockModels, inTransitModels, ...rest }) => rest),
    topModelsInStock: summary.topModelsInStock,
    topModelsInTransit: summary.topModelsInTransit,
    storeModelDetails: summary.storeModelRows,
    fastSellingStores: summary.fastSellingStores.map(({ stockModels, inTransitModels, ...rest }) => rest),
    aiAnalysis,
    sheetSynced: sheetStatus.synced,
    sheetUrl: process.env.GOOGLE_SHEET_URL || DEFAULT_SHEET_URL,
  });

  if (shouldSendTelegram()) {
    const telegramHtml = buildTelegramSummary(summary, aiAnalysis, sheetStatus);
    await sendTelegramMessage(telegramHtml);
    console.log('[Agent Ton Kho] Da gui bao cao & link Google Sheet thanh cong qua Telegram!');
  } else {
    console.log('[Agent Ton Kho] Da xuat Dashboard JSON (bo qua Telegram).');
  }
}

main().catch(async (err) => {
  console.error('[Agent Ton Kho] Loi:', err);
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_ALLOWED_CHAT_ID) {
    await sendTelegramMessage(
      `⚠️ <b>[AGENT TỒN KHO] Lỗi khi lấy tồn kho ERP:</b>\n<code>${escapeHtml(err.message)}</code>`
    ).catch(() => {});
  }
  process.exit(1);
});
