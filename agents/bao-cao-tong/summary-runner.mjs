import { GoogleGenAI } from '@google/genai';
import { fetchMonthlySubmissions } from './fetch-monthly-history.mjs';
import { escapeHtml, sendTelegramMessage } from '../../lib/telegram.mjs';
import { formatDateVN, getVietnamDate, getVietnamTimestamp } from '../../lib/date-vn.mjs';
import { saveDashboardJson, shouldSendTelegram } from '../../lib/dashboard-json.mjs';
import { mergeAndSaveMonthlyArchive } from '../../lib/monthly-archive.mjs';

const DEFAULT_SUMMARY_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/10XKDigsaA6tQavaau-aQeFiHv4trN0gKxPfhr5aH8a4/edit';

function normalizeBrand(brandRaw = '') {
  const b = String(brandRaw || '').trim();
  const lower = b.toLowerCase();
  if (lower.includes('oppo')) return 'OPPO';
  if (lower.includes('samsung')) return 'Samsung';
  if (lower.includes('apple') || lower.includes('iphone')) return 'Apple';
  if (lower.includes('xiaomi') || lower.includes('redmi') || lower.includes('poco')) return 'Xiaomi';
  if (lower.includes('vivo')) return 'vivo';
  if (lower.includes('realme')) return 'Realme';
  if (lower.includes('honor')) return 'Honor';
  if (lower.includes('tecno')) return 'Tecno';
  if (lower.includes('infinix')) return 'Infinix';
  if (lower.includes('iot')) return 'IOT';
  return b || 'Khác';
}

function classifySegment(row) {
  if (row.isNoSell) return 'No Sell';
  if (row.isIot) return 'IOT';
  const p = row.unitPriceTr || 0;
  if (p < 5) return 'Dưới 5tr';
  if (p < 10) return '5 - 10tr';
  if (p <= 20) return '10 - 20tr';
  return 'Trên 20tr';
}

function fmtMoneyTr(tr = 0) {
  const n = Number(tr || 0);
  if (n >= 1000) return `${(n / 1000).toFixed(2)} tỷ`;
  return `${Number(n.toFixed(1))} tr`;
}

function fmtPct(part, total) {
  if (!total || total <= 0) return '0.0%';
  return `${((part / total) * 100).toFixed(1)}%`;
}

function aggregateMonthlyData(raw) {
  const rows = raw.rows || [];

  // 1. Luy ke toan thang theo hang (chi Dien Thoai) + IOT rieng
  const phoneBrandMap = new Map();
  let totalPhoneQty = 0;
  let totalPhoneRevTr = 0;
  let totalIotQty = 0;
  let totalIotRevTr = 0;

  // 2. Phan khuc 10 trieu - 20 trieu (chi Dien Thoai)
  const seg1020BrandMap = new Map();
  let seg1020TotalQty = 0;
  let seg1020TotalRevTr = 0;

  // Chi tiet OPPO trong phan khuc 10 - 20 trieu
  const oppo1020 = {
    a7Pro: { qty: 0, revTr: 0, models: {} },
    reno16: { qty: 0, revTr: 0, models: {} },
    otherOppo: { qty: 0, revTr: 0, models: {} },
  };

  // Tong toan bo A7 Pro & Reno 16 cua OPPO (moi muc gia, de doi chieu neu co lech gia)
  const oppoHeroAllPrices = {
    a7ProQty: 0,
    reno16Qty: 0,
  };

  const enrichedRows = [];

  for (const r of rows) {
    const brand = normalizeBrand(r.brand);
    const segment = classifySegment(r);

    enrichedRows.push({
      ...r,
      brand,
      segment,
    });

    if (r.isNoSell || r.qty <= 0) continue;

    if (r.isIot || brand === 'IOT') {
      totalIotQty += r.qty;
      totalIotRevTr += r.revenueTr;
      continue;
    }

    // Dien thoai toan thang
    totalPhoneQty += r.qty;
    totalPhoneRevTr += r.revenueTr;
    const prevBrand = phoneBrandMap.get(brand) || { brand, qty: 0, revTr: 0 };
    prevBrand.qty += r.qty;
    prevBrand.revTr += r.revenueTr;
    phoneBrandMap.set(brand, prevBrand);

    // Kiem tra 2 model chu luc cua OPPO
    const isOppo = brand === 'OPPO';
    const isA7Pro = isOppo && /a7\s*pro/i.test(r.model);
    const isReno16 = isOppo && /reno\s*16/i.test(r.model);
    if (isA7Pro) oppoHeroAllPrices.a7ProQty += r.qty;
    if (isReno16) oppoHeroAllPrices.reno16Qty += r.qty;

    // Phan khuc 10 trieu - 20 trieu (10 <= unitPriceTr <= 20)
    if (r.unitPriceTr >= 10 && r.unitPriceTr <= 20) {
      seg1020TotalQty += r.qty;
      seg1020TotalRevTr += r.revenueTr;

      const prevSeg = seg1020BrandMap.get(brand) || { brand, qty: 0, revTr: 0 };
      prevSeg.qty += r.qty;
      prevSeg.revTr += r.revenueTr;
      seg1020BrandMap.set(brand, prevSeg);

      if (isOppo) {
        const bucket = isA7Pro
          ? oppo1020.a7Pro
          : isReno16
          ? oppo1020.reno16
          : oppo1020.otherOppo;
        bucket.qty += r.qty;
        bucket.revTr += r.revenueTr;
        bucket.models[r.model] = (bucket.models[r.model] || 0) + r.qty;
      }
    }
  }

  const mtdBrands = Array.from(phoneBrandMap.values())
    .sort((a, b) => b.revTr - a.revTr)
    .map((b) => ({
      brand: b.brand,
      qty: b.qty,
      qtyShare: fmtPct(b.qty, totalPhoneQty),
      revTr: Number(b.revTr.toFixed(2)),
      revText: fmtMoneyTr(b.revTr),
      revShare: fmtPct(b.revTr, totalPhoneRevTr),
    }));

  const seg1020Brands = Array.from(seg1020BrandMap.values())
    .sort((a, b) => b.qty - a.qty)
    .map((b) => ({
      brand: b.brand,
      qty: b.qty,
      qtyShare: fmtPct(b.qty, seg1020TotalQty),
      revTr: Number(b.revTr.toFixed(2)),
      revText: fmtMoneyTr(b.revTr),
      revShare: fmtPct(b.revTr, seg1020TotalRevTr),
    }));

  const oppoMtd = mtdBrands.find((b) => b.brand === 'OPPO') || {
    brand: 'OPPO',
    qty: 0,
    qtyShare: '0.0%',
    revTr: 0,
    revText: '0 tr',
    revShare: '0.0%',
  };

  const oppoSeg1020 = seg1020Brands.find((b) => b.brand === 'OPPO') || {
    brand: 'OPPO',
    qty: 0,
    qtyShare: '0.0%',
    revTr: 0,
    revText: '0 tr',
    revShare: '0.0%',
  };

  return {
    updatedAt: getVietnamTimestamp(),
    startDate: raw.startDate,
    endDate: raw.endDate,
    totalRows: enrichedRows.length,
    mtd: {
      totalPhoneQty,
      totalPhoneRevTr: Number(totalPhoneRevTr.toFixed(2)),
      totalPhoneRevText: fmtMoneyTr(totalPhoneRevTr),
      totalIotQty,
      totalIotRevTr: Number(totalIotRevTr.toFixed(2)),
      totalIotRevText: fmtMoneyTr(totalIotRevTr),
      oppoPhone: oppoMtd,
      oppoTotalWithIotQty: oppoMtd.qty + totalIotQty,
      oppoTotalWithIotRevText: fmtMoneyTr(oppoMtd.revTr + totalIotRevTr),
      brands: mtdBrands,
    },
    seg1020: {
      totalQty: seg1020TotalQty,
      totalRevTr: Number(seg1020TotalRevTr.toFixed(2)),
      totalRevText: fmtMoneyTr(seg1020TotalRevTr),
      oppo: oppoSeg1020,
      oppoBreakdown: {
        a7Pro: {
          qty: oppo1020.a7Pro.qty,
          revTr: Number(oppo1020.a7Pro.revTr.toFixed(2)),
          revText: fmtMoneyTr(oppo1020.a7Pro.revTr),
          models: oppo1020.a7Pro.models,
        },
        reno16: {
          qty: oppo1020.reno16.qty,
          revTr: Number(oppo1020.reno16.revTr.toFixed(2)),
          revText: fmtMoneyTr(oppo1020.reno16.revTr),
          models: oppo1020.reno16.models,
        },
        otherOppo: {
          qty: oppo1020.otherOppo.qty,
          revTr: Number(oppo1020.otherOppo.revTr.toFixed(2)),
          revText: fmtMoneyTr(oppo1020.otherOppo.revTr),
          models: oppo1020.otherOppo.models,
        },
      },
      oppoHeroAllPrices,
      brands: seg1020Brands,
    },
    rows: enrichedRows,
  };
}

async function generateSummaryAnalysis(summary) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return '';

  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  const prompt = `Bạn là Agent Báo Cáo Tổng hỗ trợ Sale OPPO Đồng Tháp.
Dưới đây là số liệu LŨY KẾ THÁNG thực tế từ ngày ${summary.startDate} đến ${summary.endDate}:
${JSON.stringify(
  {
    mtd: summary.mtd,
    seg1020: summary.seg1020,
  },
  null,
  2
)}

Hãy viết 4-5 gạch đầu dòng ĐÁNH GIÁ SẮC BÉN (tiếng Việt ngắn gọn, KHÔNG bịa thêm số):
1. Đánh giá tổng thể vị thế OPPO toàn tháng (số lượng & doanh thu so với các đối thủ lớn nhất).
2. Đánh giá riêng phân khúc 10–20 triệu: OPPO đang đứng thứ mấy, thị phần ra sao, đóng góp của A7 Pro và Reno 16.
3. Đối thủ nào đang mạnh nhất ở phân khúc 10–20 triệu cần lưu ý.
4. Gợi ý 1-2 hành động cụ thể cho team đẩy mạnh phân khúc 10–20 triệu (A7 Pro & Reno 16).
Chỉ dùng dấu gạch đầu dòng "• " và văn bản thuần.`;

  try {
    const res = await ai.models.generateContent({ model, contents: prompt });
    return (res.text || '').trim();
  } catch (err) {
    console.error('[Gemini Summary] Loi phan tich:', err.message);
    return '';
  }
}

async function pushSummaryToGoogleSheet(summary) {
  const webhookUrl = (process.env.GOOGLE_SHEET_SUMMARY_WEBHOOK_URL || '').trim();
  if (!webhookUrl) {
    console.warn('[Sheet Summary] Chua cau hinh GOOGLE_SHEET_SUMMARY_WEBHOOK_URL -> bo qua do Sheet.');
    return { synced: false, reason: 'Chưa cấu hình GOOGLE_SHEET_SUMMARY_WEBHOOK_URL' };
  }

  const payload = {
    updatedAt: summary.updatedAt,
    periodLabel: `${formatDateVN(summary.startDate)} → ${formatDateVN(summary.endDate)}`,
    mtd: summary.mtd,
    seg1020: summary.seg1020,
    rows: summary.rows.map((r) => ({
      date: r.date,
      shop: r.shop,
      channelGroup: r.channelGroup,
      reporter: r.reporter,
      brand: r.brand,
      model: r.model,
      qty: r.qty,
      unitPriceTr: r.unitPriceTr,
      revenueTr: r.revenueTr,
      revenueText: r.revenueText,
      segment: r.segment,
    })),
  };

  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    redirect: 'follow',
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Google Sheet Summary Webhook loi (${res.status}): ${text.slice(0, 200)}`);
  }
  console.log('[Sheet Summary] Da do du lieu len Google Sheet thanh cong:', text.slice(0, 200));
  return { synced: true };
}

function buildTelegramReport(summary, aiAnalysis, sheetStatus) {
  const sheetUrl = process.env.GOOGLE_SHEET_SUMMARY_URL || DEFAULT_SUMMARY_SHEET_URL;
  const periodStr = `${formatDateVN(summary.startDate)} → ${formatDateVN(summary.endDate)}`;

  // 1. Bang MTD tat ca cac hang
  const mtdLines = summary.mtd.brands
    .map((b) => {
      const icon = b.brand === 'OPPO' ? '🟢' : '▪️';
      return `${icon} <b>${escapeHtml(b.brand)}</b>: <b>${b.qty} máy</b> (${b.qtyShare}) | <b>${escapeHtml(
        b.revText
      )}</b> (${b.revShare})`;
    })
    .join('\n');

  // 2. Bang phan khuc 10 - 20 trieu
  const segLines =
    summary.seg1020.brands.length > 0
      ? summary.seg1020.brands
          .map((b, i) => {
            const icon = b.brand === 'OPPO' ? '🟢' : i === 0 ? '🏆' : '▪️';
            return `${icon} <b>${escapeHtml(b.brand)}</b>: <b>${b.qty} máy</b> (Thị phần SL: <b>${
              b.qtyShare
            }</b>) | ${escapeHtml(b.revText)} (${b.revShare})`;
          })
          .join('\n')
      : '  <i>(Chưa có máy nào trong phân khúc 10–20 triệu)</i>';

  const { a7Pro, reno16, otherOppo } = summary.seg1020.oppoBreakdown;
  const { a7ProQty, reno16Qty } = summary.seg1020.oppoHeroAllPrices;
  const extraPriceNote =
    a7ProQty !== a7Pro.qty || reno16Qty !== reno16.qty
      ? `\n  <i>(Ghi chú tổng mọi tầm giá: A7 Pro = ${a7ProQty} máy, Reno 16 = ${reno16Qty} máy)</i>`
      : '';

  const sheetNote = sheetStatus.synced
    ? `✅ Đã tổng hợp ${summary.totalRows} dòng team đã báo lên Google Sheet!`
    : `⚠️ Chưa đổ Sheet (${escapeHtml(sheetStatus.reason || 'kiểm tra lại URL')})`;

  return [
    `📊 <b>[AGENT BÁO CÁO TỔNG] LŨY KẾ THÁNG &amp; PHÂN KHÚC 10–20 TRIỆU</b>`,
    `📅 Giai đoạn: <b>${escapeHtml(periodStr)}</b> · ⏱ Cập nhật: ${escapeHtml(summary.updatedAt)}`,
    '',
    `🏆 <b>1. LŨY KẾ TOÀN THÁNG (01 → NGÀY -1):</b>`,
    `• <b>OPPO ĐT:</b> <b>${summary.mtd.oppoPhone.qty} máy</b> (${summary.mtd.oppoPhone.qtyShare}) | <b>${escapeHtml(
      summary.mtd.oppoPhone.revText
    )}</b> (${summary.mtd.oppoPhone.revShare})`,
    `• <b>IOT (X2/X4):</b> ${summary.mtd.totalIotQty} SP | ${escapeHtml(summary.mtd.totalIotRevText)} → <b>Tổng OPPO ĐT+IOT: ${
      summary.mtd.oppoTotalWithIotQty
    } | ${escapeHtml(summary.mtd.oppoTotalWithIotRevText)}</b>`,
    `• <b>Tổng toàn hãng (ĐT):</b> ${summary.mtd.totalPhoneQty} máy | ${escapeHtml(summary.mtd.totalPhoneRevText)}`,
    '',
    `📋 <b>So sánh các hãng (Lũy kế tháng):</b>`,
    mtdLines || '<i>(Chưa có dữ liệu)</i>',
    '',
    `💎 <b>2. PHÂN KHÚC 10 TRIỆU – 20 TRIỆU:</b>`,
    `• <b>Tổng phân khúc 10–20tr:</b> <b>${summary.seg1020.totalQty} máy</b> | ${escapeHtml(
      summary.seg1020.totalRevText
    )}`,
    `• <b>OPPO phân khúc 10–20tr:</b> <b>${summary.seg1020.oppo.qty} máy</b> (Thị phần: <b>${
      summary.seg1020.oppo.qtyShare
    }</b>) | ${escapeHtml(summary.seg1020.oppo.revText)}`,
    `  ├ <b>A7 Pro:</b> <b>${a7Pro.qty} máy</b> (${escapeHtml(a7Pro.revText)})`,
    `  ├ <b>Reno 16:</b> <b>${reno16.qty} máy</b> (${escapeHtml(reno16.revText)})`,
    `  └ <b>OPPO khác (10–20tr):</b> ${otherOppo.qty} máy (${escapeHtml(otherOppo.revText)})${extraPriceNote}`,
    '',
    `⚔️ <b>So sánh các hãng (Phân khúc 10–20 triệu):</b>`,
    segLines,
    '',
    aiAnalysis ? `🤖 <b>Đánh giá &amp; Đề xuất:</b>\n${escapeHtml(aiAnalysis)}` : '',
    '',
    `📑 <b>Google Sheet Data tháng 12:</b> ${sheetNote}`,
    `👉 <a href="${escapeHtml(sheetUrl)}">Mở Google Sheet: Data tháng 12</a>`,
  ]
    .filter(Boolean)
    .join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const dateArg = args.find((a) => a.startsWith('--end-date='))?.split('=')[1];
  const endDate = dateArg || getVietnamDate(-1);

  console.log(`[Agent Bao Cao Tong] Bat dau chay luy ke 01 -> ${endDate}...`);
  const raw = await fetchMonthlySubmissions({ endDate });

  // Gop voi kho luu tru vinh vien data/monthly/YYYY-MM.json de khong bao gio mat ngay cu khi app xoa
  const yearMonth = endDate.slice(0, 7);
  const archived = mergeAndSaveMonthlyArchive({
    yearMonth,
    scrapedRows: raw.rows,
    startDate: raw.startDate,
    endDate: raw.endDate,
  });

  const summary = aggregateMonthlyData({
    ...raw,
    rows: archived.rows,
  });

  const [aiAnalysis, sheetStatus] = await Promise.all([
    generateSummaryAnalysis(summary),
    pushSummaryToGoogleSheet(summary).catch((err) => {
      console.error('[Sheet Summary] Loi do Sheet:', err.message);
      return { synced: false, reason: err.message };
    }),
  ]);

  saveDashboardJson('bao-cao-tong.json', {
    agent: 'Agent Báo Cáo Tổng',
    updatedAt: summary.updatedAt,
    updatedAtIso: new Date().toISOString(),
    startDate: summary.startDate,
    endDate: summary.endDate,
    periodLabel: `${formatDateVN(summary.startDate)} → ${formatDateVN(summary.endDate)}`,
    savedDates: archived.savedDates,
    totalRows: summary.totalRows,
    mtd: summary.mtd,
    seg1020: summary.seg1020,
    aiAnalysis,
    sheetSynced: sheetStatus.synced,
    sheetUrl: process.env.GOOGLE_SHEET_SUMMARY_URL || DEFAULT_SUMMARY_SHEET_URL,
  });

  if (shouldSendTelegram()) {
    const telegramHtml = buildTelegramReport(summary, aiAnalysis, sheetStatus);
    await sendTelegramMessage(telegramHtml);
    console.log('[Agent Bao Cao Tong] Da gui bao cao & do Sheet thanh cong!');
  } else {
    console.log('[Agent Bao Cao Tong] Da xuat Dashboard JSON (bo qua Telegram).');
  }
}

main().catch(async (err) => {
  console.error('[Agent Bao Cao Tong] Loi:', err);
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_ALLOWED_CHAT_ID) {
    await sendTelegramMessage(
      `⚠️ <b>[AGENT BÁO CÁO TỔNG] Lỗi khi tổng hợp dữ liệu tháng:</b>\n<code>${escapeHtml(err.message)}</code>`
    ).catch(() => {});
  }
  process.exit(1);
});
