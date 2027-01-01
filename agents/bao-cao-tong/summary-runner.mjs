import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { fetchMonthlySubmissions } from './fetch-monthly-history.mjs';
import { escapeHtml, sendTelegramMessage } from '../../lib/telegram.mjs';
import { formatDateVN, getVietnamDate, getVietnamTimestamp } from '../../lib/date-vn.mjs';
import { saveDashboardJson, shouldSendTelegram } from '../../lib/dashboard-json.mjs';
import { loadMonthlyArchive, mergeAndSaveMonthlyArchive } from '../../lib/monthly-archive.mjs';

function toMonthTag(yearMonth = '') {
  const [y, m] = String(yearMonth).split('-');
  return y && m ? `T${m}-${y}` : yearMonth;
}

function listArchivedYearMonths() {
  try {
    const dir = path.resolve('data/monthly');
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => /^\d{4}-\d{2}\.json$/.test(f))
      .map((f) => f.slice(0, 7))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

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
  const isNoSell = row.isNoSell || (Number(row.qty || 0) === 0 && Number(row.revenueTr || 0) === 0);
  if (isNoSell) return 'No Sell';
  const isIot =
    row.isIot ||
    /iot|tai nghe|đồng hồ|watch|buds|enco|pad|tablet|phụ kiện/i.test(`${row.brand} ${row.model}`);
  if (isIot) return 'IOT';
  const p = Number(row.unitPriceTr || 0);
  if (p < 5) return 'Dưới 5tr';
  if (p < 10) return '5 - 10tr';
  if (p <= 20) return '10 - 20tr';
  return 'Trên 20tr';
}

function prepareIncomingRows(rows = []) {
  return rows.map((r) => {
    const brand = normalizeBrand(r.brand);
    const qty = Number(r.qty || 0);
    const revenueTr = Number(Number(r.revenueTr || 0).toFixed(2));
    const unitPriceTr = qty > 0 ? Number((revenueTr / qty).toFixed(2)) : 0;
    const isNoSell = Boolean(r.isNoSell) || (qty === 0 && revenueTr === 0);
    const isIot =
      Boolean(r.isIot) ||
      brand === 'IOT' ||
      /iot|tai nghe|đồng hồ|watch|buds|enco|pad|tablet|phụ kiện/i.test(`${brand} ${r.model}`);
    const normalized = {
      date: r.date,
      shop: r.shop || '',
      channelGroup: r.channelGroup || '',
      reporter: r.reporter || '',
      brand,
      model: r.model || '',
      qty,
      unitPriceTr,
      revenueTr,
      isNoSell,
      isIot,
    };
    normalized.segment = r.segment || classifySegment(normalized);
    return normalized;
  });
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

/**
 * Buoc 1: Day noi tiep lich su bao so vao tab rieng cua thang ("Data TMM-YYYY") tren Google Sheet
 * (TUYET DOI KHONG xoa du lieu thang cu!). Neu Sheet chua cap nhat Apps Script da-thang moi -> TU CHOI ghi de!
 */
async function appendToSheetAndReadAll(incomingRows, yearMonth) {
  const webhookUrl = (process.env.GOOGLE_SHEET_SUMMARY_WEBHOOK_URL || '').trim();
  const tag = toMonthTag(yearMonth);
  if (!webhookUrl) {
    return { usedSheetAsSource: false, reason: 'Chưa cấu hình GOOGLE_SHEET_SUMMARY_WEBHOOK_URL', rows: incomingRows };
  }

  const sep = webhookUrl.includes('?') ? '&' : '?';
  const probeRes = await fetch(`${webhookUrl}${sep}yearMonth=${encodeURIComponent(yearMonth)}`, {
    method: 'GET',
    redirect: 'follow',
  });
  const probeText = await probeRes.text();
  let probeJson = null;
  try {
    probeJson = JSON.parse(probeText);
  } catch {}

  if (!probeJson || probeJson.multiMonth !== true || !Array.isArray(probeJson.allRows)) {
    console.warn(
      `[Data ${tag}] Sheet chua nang cap Apps Script da-thang (multiMonth) -> BO QUA ghi Sheet de BAO VE 100% cac tab thang cu!`
    );
    return {
      usedSheetAsSource: false,
      needsScriptUpgrade: true,
      reason: `Đã khóa ghi đè để bảo vệ tháng cũ — dán Apps Script đa-tháng mới để tự tạo tab "${tag}"`,
      rows: incomingRows,
    };
  }

  const postRes = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'append_and_read',
      yearMonth,
      incomingRows,
    }),
    redirect: 'follow',
  });

  const postData = await postRes.json();
  if (!postRes.ok || !postData.ok || !Array.isArray(postData.allRows)) {
    throw new Error(`Loi append_and_read tren Data ${tag}: ${JSON.stringify(postData).slice(0, 200)}`);
  }

  console.log(
    `[Data ${tag}] Da noi tiep +${postData.appended} dong moi vao tab "Data ${tag}" -> Tong: ${postData.totalStored} dong!`
  );

  return {
    usedSheetAsSource: true,
    appendedCount: postData.appended || 0,
    totalStored: postData.totalStored || postData.allRows.length,
    rows: prepareIncomingRows(postData.allRows),
  };
}

async function writeSummaryTabsToSheet(summary, yearMonth, needsScriptUpgrade) {
  const webhookUrl = (process.env.GOOGLE_SHEET_SUMMARY_WEBHOOK_URL || '').trim();
  if (!webhookUrl) return { synced: false };

  // TUYET DOI KHONG goi legacyPayload nua vi Apps Script cu se clearContents() xoa mat du lieu thang truoc!
  if (needsScriptUpgrade) {
    console.warn('[Kho Data Thang] Bo qua writeSummaryTabsToSheet (chong xoa thang cu tren Apps Script cu).');
    return { synced: false, protectedOldMonths: true };
  }

  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'write_summary',
      yearMonth,
      updatedAt: summary.updatedAt,
      periodLabel: summary.periodLabel,
      mtd: summary.mtd,
      seg1020: summary.seg1020,
      heroModels: summary.heroModels,
    }),
    redirect: 'follow',
  });
  return { synced: res.ok };
}

/**
 * Buoc 2: Tinh toan bao cao 100% tu du lieu da luu trong "Data thang 12" (khong doc tu trang bao cao web app)
 * Gom dung 3 trong tam:
 * 1) Luy ke thang so luong & doanh thu hien tai
 * 2) Phan khuc 10 - 20 trieu
 * 3) So may Reno 16 & OPPO A7 Pro
 */
function buildReportFromStoredRows({ rows, yearMonth, fallbackStartDate, fallbackEndDate }) {
  // Chi loc cac dong thuoc thang hien tai (YYYY-MM)
  const monthRows = rows.filter((r) => !r.date || r.date.startsWith(yearMonth));
  const datesSet = new Set(monthRows.map((r) => r.date).filter(Boolean));
  const savedDates = Array.from(datesSet).sort();
  const startDate = savedDates[0] || fallbackStartDate;
  const endDate = savedDates[savedDates.length - 1] || fallbackEndDate;

  const phoneBrandMap = new Map();
  let totalPhoneQty = 0;
  let totalPhoneRevTr = 0;
  let totalIotQty = 0;
  let totalIotRevTr = 0;

  const seg1020BrandMap = new Map();
  let seg1020TotalQty = 0;
  let seg1020TotalRevTr = 0;

  // So may Reno 16 va OPPO A7 Pro toan thang (tinh tren toan bo du lieu da luu trong Data thang 12)
  const heroModels = {
    reno16: { qty: 0, revTr: 0, variants: {} },
    a7Pro: { qty: 0, revTr: 0, variants: {} },
  };

  // Chi tiet OPPO rieng trong phan khuc 10-20tr
  const oppo1020 = {
    a7Pro: { qty: 0, revTr: 0 },
    reno16: { qty: 0, revTr: 0 },
    otherOppo: { qty: 0, revTr: 0 },
  };

  for (const r of monthRows) {
    if (r.isNoSell || r.qty <= 0) continue;

    if (r.isIot || r.brand === 'IOT') {
      totalIotQty += r.qty;
      totalIotRevTr += r.revenueTr;
      continue;
    }

    // 1. Luy ke thang toan bo Dien Thoai
    totalPhoneQty += r.qty;
    totalPhoneRevTr += r.revenueTr;
    const prevBrand = phoneBrandMap.get(r.brand) || { brand: r.brand, qty: 0, revTr: 0 };
    prevBrand.qty += r.qty;
    prevBrand.revTr += r.revenueTr;
    phoneBrandMap.set(r.brand, prevBrand);

    // 2. Dem chinh xac so may Reno 16 & OPPO A7 Pro
    const isOppo = r.brand === 'OPPO';
    const isReno16 = isOppo && /reno\s*16/i.test(r.model);
    const isA7Pro = isOppo && /a7\s*pro/i.test(r.model);

    if (isReno16) {
      heroModels.reno16.qty += r.qty;
      heroModels.reno16.revTr += r.revenueTr;
      heroModels.reno16.variants[r.model] = (heroModels.reno16.variants[r.model] || 0) + r.qty;
    }
    if (isA7Pro) {
      heroModels.a7Pro.qty += r.qty;
      heroModels.a7Pro.revTr += r.revenueTr;
      heroModels.a7Pro.variants[r.model] = (heroModels.a7Pro.variants[r.model] || 0) + r.qty;
    }

    // 3. Phan khuc 10 - 20 trieu (10 <= unitPriceTr <= 20)
    if (r.unitPriceTr >= 10 && r.unitPriceTr <= 20) {
      seg1020TotalQty += r.qty;
      seg1020TotalRevTr += r.revenueTr;

      const prevSeg = seg1020BrandMap.get(r.brand) || { brand: r.brand, qty: 0, revTr: 0 };
      prevSeg.qty += r.qty;
      prevSeg.revTr += r.revenueTr;
      seg1020BrandMap.set(r.brand, prevSeg);

      if (isOppo) {
        const bucket = isA7Pro ? oppo1020.a7Pro : isReno16 ? oppo1020.reno16 : oppo1020.otherOppo;
        bucket.qty += r.qty;
        bucket.revTr += r.revenueTr;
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
    startDate,
    endDate,
    periodLabel: `${formatDateVN(startDate)} → ${formatDateVN(endDate)}`,
    savedDates,
    totalRows: monthRows.length,
    mtd: {
      totalPhoneQty,
      totalPhoneRevTr: Number(totalPhoneRevTr.toFixed(2)),
      totalPhoneRevText: fmtMoneyTr(totalPhoneRevTr),
      totalIotQty,
      totalIotRevTr: Number(totalIotRevTr.toFixed(2)),
      totalIotRevText: fmtMoneyTr(totalIotRevTr),
      oppoPhone: oppoMtd,
      oppoTotalWithIotQty: oppoMtd.qty + totalIotQty,
      oppoTotalWithIotRevTr: Number((oppoMtd.revTr + totalIotRevTr).toFixed(2)),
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
        },
        reno16: {
          qty: oppo1020.reno16.qty,
          revTr: Number(oppo1020.reno16.revTr.toFixed(2)),
          revText: fmtMoneyTr(oppo1020.reno16.revTr),
        },
        otherOppo: {
          qty: oppo1020.otherOppo.qty,
          revTr: Number(oppo1020.otherOppo.revTr.toFixed(2)),
          revText: fmtMoneyTr(oppo1020.otherOppo.revTr),
        },
      },
      brands: seg1020Brands,
    },
    heroModels: {
      reno16: {
        qty: heroModels.reno16.qty,
        revTr: Number(heroModels.reno16.revTr.toFixed(2)),
        revText: fmtMoneyTr(heroModels.reno16.revTr),
        variants: heroModels.reno16.variants,
      },
      a7Pro: {
        qty: heroModels.a7Pro.qty,
        revTr: Number(heroModels.a7Pro.revTr.toFixed(2)),
        revText: fmtMoneyTr(heroModels.a7Pro.revTr),
        variants: heroModels.a7Pro.variants,
      },
    },
    rows: monthRows,
  };
}

async function generateSummaryAnalysis(summary) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return '';

  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  const prompt = `Bạn là Agent Báo Cáo Tổng hỗ trợ Sale OPPO Đồng Tháp.
Dữ liệu được tổng hợp trực tiếp từ kho lưu trữ nối tiếp "Data tháng 12" (${summary.periodLabel}, tổng ${summary.savedDates.length} ngày đã lưu):
${JSON.stringify(
  {
    luyKeThangHienTai: {
      oppoDienThoai: summary.mtd.oppoPhone,
      oppoTongKemIot: {
        qty: summary.mtd.oppoTotalWithIotQty,
        revText: summary.mtd.oppoTotalWithIotRevText,
      },
      cacHang: summary.mtd.brands,
    },
    phanKhuc10_20tr: summary.seg1020,
    modelChuLucToanThang: summary.heroModels,
  },
  null,
  2
)}

Hãy viết 4 gạch đầu dòng TÓM TẮT NGẮN GỌN, SẮC BÉN (tiếng Việt, KHÔNG bịa thêm số):
1. Lũy kế tháng hiện tại: số lượng máy & doanh thu OPPO và vị thế so với đối thủ.
2. Phân khúc 10–20 triệu: số lượng máy & thị phần OPPO so với các hãng cạnh tranh chính.
3. Kết quả 2 model chủ lực Reno 16 và OPPO A7 Pro hiện tại.
4. Gợi ý 1 hành động trọng tâm để đẩy mạnh phân khúc 10–20tr.
Chỉ dùng dấu gạch đầu dòng "• " và văn bản thuần.`;

  try {
    const res = await ai.models.generateContent({ model, contents: prompt });
    return (res.text || '').trim();
  } catch (err) {
    console.error('[Gemini Summary] Loi phan tich:', err.message);
    return '';
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dateArg = args.find((a) => a.startsWith('--end-date='))?.split('=')[1];
  // Mac dinh thu thap den ngay HIEN TAI (hom nay) de co Luy ke thang so luong & doanh thu hien tai
  const endDate = dateArg || getVietnamDate(0);
  const yearMonth = endDate.slice(0, 7);

  console.log(`[Agent Bao Cao Tong] Buoc 1: Thu thap Lich su bao so tren web den ${endDate}...`);
  const scraped = await fetchMonthlySubmissions({ endDate });

  // Gop voi kho GitHub backup (de dam bao nhung ngay da luu truoc do luon duoc day du len Data thang 12)
  const localArchived = mergeAndSaveMonthlyArchive({
    yearMonth,
    scrapedRows: scraped.rows,
    startDate: `${yearMonth}-01`,
    endDate,
  });
  const preparedIncoming = prepareIncomingRows(localArchived.rows);

  const monthTag = toMonthTag(yearMonth);
  console.log(`[Agent Bao Cao Tong] Buoc 2: Luu noi tiep vao tab "Data ${monthTag}" (khong xoa thang cu)...`);
  const sheetStore = await appendToSheetAndReadAll(preparedIncoming, yearMonth);

  if (sheetStore.usedSheetAsSource && sheetStore.rows.length > 0) {
    mergeAndSaveMonthlyArchive({
      yearMonth,
      scrapedRows: sheetStore.rows,
      startDate: `${yearMonth}-01`,
      endDate,
    });
  }

  console.log(`[Agent Bao Cao Tong] Buoc 3: Lap bao cao thang ${monthTag}...`);
  const summary = buildReportFromStoredRows({
    rows: sheetStore.rows,
    yearMonth,
    fallbackStartDate: `${yearMonth}-01`,
    fallbackEndDate: endDate,
  });

  const [aiAnalysis, summaryTabStatus] = await Promise.all([
    generateSummaryAnalysis(summary),
    writeSummaryTabsToSheet(summary, yearMonth, sheetStore.needsScriptUpgrade).catch((err) => {
      console.error(`[Data ${monthTag}] Loi ghi tab tom tat:`, err.message);
      return { synced: false };
    }),
  ]);

  // Luu kem lich su cac thang truoc (VD: 2026-12) de Dashboard co the chuyen xem giua Thang moi & Thang cu tuc thi!
  const allMonths = Array.from(new Set([yearMonth, ...listArchivedYearMonths()])).sort().reverse();
  const historyByMonth = {};
  for (const ym of allMonths) {
    if (ym === yearMonth) {
      const { rows: _omit, ...slimCur } = summary;
      historyByMonth[ym] = { ...slimCur, yearMonth: ym, monthTag: toMonthTag(ym) };
    } else {
      const arch = loadMonthlyArchive(ym);
      const archRows = prepareIncomingRows(Object.values(arch.byDate || {}).flat());
      const pastSum = buildReportFromStoredRows({
        rows: archRows,
        yearMonth: ym,
        fallbackStartDate: `${ym}-01`,
        fallbackEndDate: `${ym}-28`,
      });
      const { rows: _omit, ...slimPast } = pastSum;
      historyByMonth[ym] = { ...slimPast, yearMonth: ym, monthTag: toMonthTag(ym) };
    }
  }

  saveDashboardJson('bao-cao-tong.json', {
    agent: 'Agent Báo Cáo Tổng',
    yearMonth,
    monthTag,
    availableMonths: allMonths,
    historyByMonth,
    sourceOfTruth: sheetStore.usedSheetAsSource
      ? `Google Sheet tab "Data ${monthTag}" (Tự tạo sheet theo tháng, không xóa tháng cũ)`
      : `Kho lưu trữ nối tiếp ${monthTag} (Đã khóa ghi đè để bảo vệ các tab tháng cũ trên Sheet)`,
    usedSheetAsSource: sheetStore.usedSheetAsSource,
    appendedToday: sheetStore.appendedCount ?? 0,
    updatedAt: summary.updatedAt,
    updatedAtIso: new Date().toISOString(),
    startDate: summary.startDate,
    endDate: summary.endDate,
    periodLabel: summary.periodLabel,
    savedDates: summary.savedDates,
    totalRows: summary.totalRows,
    mtd: summary.mtd,
    seg1020: summary.seg1020,
    heroModels: summary.heroModels,
    aiAnalysis,
    sheetSynced: summaryTabStatus.synced,
    sheetUrl: process.env.GOOGLE_SHEET_SUMMARY_URL || DEFAULT_SUMMARY_SHEET_URL,
  });

  if (shouldSendTelegram()) {
    const msg = [
      `📊 <b>[AGENT BÁO CÁO TỔNG] TỪ KHO "DATA THÁNG 12"</b>`,
      `📅 Lũy kế: <b>${escapeHtml(summary.periodLabel)}</b> (${summary.savedDates.length} ngày · ${summary.totalRows} dòng)`,
      '',
      `1️⃣ <b>Lũy kế tháng hiện tại (OPPO):</b>`,
      `• Điện thoại: <b>${summary.mtd.oppoPhone.qty} máy</b> | <b>${escapeHtml(summary.mtd.oppoPhone.revText)}</b> (Share SL: ${summary.mtd.oppoPhone.qtyShare} · DT: ${summary.mtd.oppoPhone.revShare})`,
      `• Tổng kèm IOT: <b>${summary.mtd.oppoTotalWithIotQty} SP</b> | <b>${escapeHtml(summary.mtd.oppoTotalWithIotRevText)}</b>`,
      '',
      `2️⃣ <b>Phân khúc 10–20 triệu:</b>`,
      `• OPPO: <b>${summary.seg1020.oppo.qty} / ${summary.seg1020.totalQty} máy</b> (Thị phần: <b>${summary.seg1020.oppo.qtyShare}</b>) | ${escapeHtml(summary.seg1020.oppo.revText)}`,
      '',
      `3️⃣ <b>Model chủ lực lũy kế tháng:</b>`,
      `• <b>OPPO Reno 16:</b> <b>${summary.heroModels.reno16.qty} máy</b> (${escapeHtml(summary.heroModels.reno16.revText)})`,
      `• <b>OPPO A7 Pro:</b> <b>${summary.heroModels.a7Pro.qty} máy</b> (${escapeHtml(summary.heroModels.a7Pro.revText)})`,
    ].join('\n');
    await sendTelegramMessage(msg);
  } else {
    console.log('[Agent Bao Cao Tong] Da cap nhat bao-cao-tong.json tu kho Data thang 12!');
  }
}

main().catch((err) => {
  console.error('[Agent Bao Cao Tong] Loi:', err);
  process.exit(1);
});
