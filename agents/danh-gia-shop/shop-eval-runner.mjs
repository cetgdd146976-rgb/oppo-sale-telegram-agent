import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { GoogleGenAI } from '@google/genai';
import { escapeHtml, sendTelegramMessage } from '../../lib/telegram.mjs';
import { formatDateVN, getVietnamDate, getVietnamTimestamp } from '../../lib/date-vn.mjs';
import { saveDashboardJson, shouldSendTelegram } from '../../lib/dashboard-json.mjs';
import { mergeAndSaveMonthlyArchive } from '../../lib/monthly-archive.mjs';

function getVietnamHour() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  return h === 24 ? 0 : h;
}

function loadSavedPgShopDirectory() {
  try {
    const p = path.resolve('public/data/danh-gia-shop.json');
    if (!fs.existsSync(p)) return [];
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!Array.isArray(d.shops)) return [];
    return d.shops
      .filter((s) => s.shopName && Number(s.pgCount || 0) > 0)
      .map((s) => ({
        shopName: s.shopName,
        channelGroup: s.channelGroup || '',
        pgCount: Number(s.pgCount || 1),
        pgNames: Array.isArray(s.pgNames) ? s.pgNames : [],
      }));
  } catch {
    return [];
  }
}

function mergePgShopDirectories(liveDirs = [], savedDirs = []) {
  const byKey = new Map();
  for (const s of savedDirs) {
    byKey.set(s.shopName.trim().toLowerCase(), { ...s });
  }
  for (const s of liveDirs) {
    const k = s.shopName.trim().toLowerCase();
    const prev = byKey.get(k);
    byKey.set(k, {
      shopName: s.shopName,
      channelGroup: s.channelGroup || prev?.channelGroup || '',
      pgCount: s.pgCount || prev?.pgCount || 1,
      pgNames: s.pgNames?.length ? s.pgNames : prev?.pgNames || [],
    });
  }
  return Array.from(byKey.values());
}

const DEFAULT_URL = 'https://dashboard-535cb.web.app/';

function parseMoneyTr(raw = '') {
  const s = String(raw || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!s || s.includes('no sell')) return 0;
  const ty = s.match(/(-?\d+(?:[.,]\d+)?)\s*t[ỷy]/);
  if (ty) return Number(ty[1].replace(',', '.')) * 1000;
  const tr = s.match(/(-?\d+(?:[.,]\d+)?)\s*tr/);
  if (tr) return Number(tr[1].replace(',', '.'));
  const k = s.match(/(-?\d+(?:[.,]\d+)?)\s*(?:k|nghìn|nghin)/);
  if (k) return Number(k[1].replace(',', '.')) / 1000;
  return 0;
}

function normalizeBrand(brandRaw = '') {
  const lower = String(brandRaw || '').toLowerCase();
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
  return brandRaw || 'Khác';
}

function fmtMoneyTr(tr = 0) {
  const n = Number(tr || 0);
  if (n >= 1000) return `${(n / 1000).toFixed(2)} tỷ`;
  return `${Number(n.toFixed(1))} tr`;
}

async function ensureLoggedIn(page) {
  const navSelector = 'nav[aria-label="Chuyển mục nghiệp vụ Sale"]';
  if (await page.locator(navSelector).isVisible().catch(() => false)) return;

  const role = (process.env.DASHBOARD_ROLE || 'SALE').trim();
  const username = (process.env.DASHBOARD_USERNAME || '').trim();
  const password = (process.env.DASHBOARD_PASSWORD || '').trim();

  const roleBtn = page
    .locator(
      `button:has-text("VÀO ${role}"):visible, button[aria-label*="${role}"]:visible, button:has-text("${role}"):visible`
    )
    .first();
  if (await roleBtn.isVisible({ timeout: 10000 }).catch(() => false)) {
    await roleBtn.click();
    await page.locator('input:visible').first().waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(800);
  }
  if (await page.locator(navSelector).isVisible().catch(() => false)) return;

  const userInput = page
    .locator('input[placeholder*="mã nhân viên" i]:visible, input[type="text"]:visible')
    .first();
  if (await userInput.isVisible({ timeout: 6000 }).catch(() => false)) {
    await userInput.fill(username);
  }

  const passInput = page
    .locator('input[placeholder*="mật khẩu" i]:visible, input[type="password"]:visible')
    .first();
  if (await passInput.isVisible({ timeout: 3000 }).catch(() => false)) {
    await passInput.fill(password);
  }

  const submitBtn = page
    .locator('button[type="submit"]:visible, button:has-text("ĐĂNG NHẬP"):visible')
    .first();
  if (await submitBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
    await submitBtn.click();
  } else {
    await page.keyboard.press('Enter');
  }

  await page.locator(navSelector).waitFor({ state: 'visible', timeout: 25000 });
}

async function fetchPgShopsAndMonthlyHistory(endDate) {
  const [year, month, day] = endDate.split('-');
  const startDate = `${year}-${month}-01`;
  const startMmDd = `${month}-01`;
  const endMmDd = `${month}-${day}`;

  const url = process.env.DASHBOARD_URL || DEFAULT_URL;
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      locale: 'vi-VN',
      timezoneId: 'Asia/Ho_Chi_Minh',
    });
    const page = await context.newPage();

    console.log(`[DanhGiaShop] Dang mo ${url}...`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page
      .locator(
        'nav[aria-label="Chuyển mục nghiệp vụ Sale"]:visible, button:has-text("VÀO SALE"):visible, button[aria-label*="SALE"]:visible'
      )
      .first()
      .waitFor({ state: 'visible', timeout: 25000 })
      .catch(() => {});
    await page.waitForTimeout(1000);

    await ensureLoggedIn(page);

    // 1. Vao tab Ket Qua -> doc danh sach chinh xac cac Shop CO PG tu Bang 3 (Thang)
    const ketQuaBtn = page
      .locator('nav[aria-label="Chuyển mục nghiệp vụ Sale"] button:has-text("Kết Quả")')
      .first();
    if (await ketQuaBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
      await ketQuaBtn.click();
      await page.waitForTimeout(1500);
    }

    const dateInput = page.locator('input#sale-report-date-picker').first();
    if (await dateInput.isVisible({ timeout: 4000 }).catch(() => false)) {
      await dateInput.fill(endDate);
      await dateInput.dispatchEvent('change');
      await page.waitForTimeout(1500);
    }

    await page.locator('main table tbody tr').first().waitFor({ state: 'visible', timeout: 12000 }).catch(() => {});

    const pgShopDirectory = await page.evaluate(() => {
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const tables = document.querySelectorAll('main table');
      const monthTable = tables[2] || tables[0];
      if (!monthTable) return [];

      const shops = [];
      let currentShop = null;

      Array.from(monthTable.querySelectorAll('tbody tr')).forEach((tr) => {
        const tds = Array.from(tr.querySelectorAll('td'));
        if (tds.length < 3) return;
        const col0 = clean(tds[0].innerText);
        const col1 = clean(tds[1].innerText);
        if (!col0 || col0.includes('TỔNG TEAM')) return;

        if (col1.includes('↳ PG')) {
          if (currentShop) {
            currentShop.pgNames.push(col0);
          }
          return;
        }

        // Kiem tra co phai shop co PG khong (loai bo 0 PG)
        const pgMatch = col0.match(/(\d+)\s*PGs?/i);
        const pgCount = pgMatch ? Number(pgMatch[1]) : 0;
        const cleanShopName = col0
          .replace(/\d+\s*PGs?.*$/i, '')
          .replace(/0\s*PG.*$/i, '')
          .trim();

        currentShop = {
          shopName: cleanShopName,
          channelGroup: col1,
          pgCount,
          pgNames: [],
        };
        if (pgCount > 0) {
          shops.push(currentShop);
        }
      });

      return shops;
    });

    console.log(`[DanhGiaShop] Tim thay ${pgShopDirectory.length} shop co PG.`);

    // 2. Chuyen sang tab Bao So -> chon ky Thang -> mo Lich su bao so
    const baoSoBtn = page
      .locator('nav[aria-label="Chuyển mục nghiệp vụ Sale"] button:has-text("Báo số")')
      .first();
    await baoSoBtn.click();
    await page.waitForTimeout(1200);

    const monthBtn = page
      .locator('[aria-label="Bộ lọc thời gian của Sale"] button:has-text("Tháng")')
      .first();
    if (await monthBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
      await monthBtn.click();
      await page.waitForTimeout(2200);
    }

    const historyToggle = page.locator('main button:has-text("Lịch sử báo số")').first();
    await historyToggle.waitFor({ state: 'visible', timeout: 15000 });
    const isExpanded = await page
      .locator('main table.w-full.text-left.border-collapse tbody tr')
      .first()
      .isVisible()
      .catch(() => false);
    if (!isExpanded) {
      await historyToggle.click();
      await page
        .locator('main table.w-full.text-left.border-collapse tbody tr')
        .first()
        .waitFor({ state: 'visible', timeout: 15000 })
        .catch(() => {});
      await page.waitForTimeout(1000);
    }

    const rawRows = await page.evaluate(() => {
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const table = document.querySelector('main table.w-full.text-left.border-collapse');
      if (!table) return [];
      return Array.from(table.querySelectorAll('tbody tr'))
        .map((tr) => {
          const tds = Array.from(tr.querySelectorAll('td')).map((td) => clean(td.innerText));
          if (tds.length < 8) return null;
          return {
            dateMmDd: tds[0],
            shop: tds[1],
            channelGroup: tds[2],
            reporter: tds[3],
            brandRaw: tds[4],
            model: tds[5],
            qtyRaw: tds[6],
            revenueText: tds[7],
          };
        })
        .filter(Boolean);
    });

    const scrapedForArchive = [];
    for (const r of rawRows) {
      let mmdd = r.dateMmDd;
      if (/^\d{4}-\d{2}-\d{2}$/.test(mmdd)) mmdd = mmdd.slice(5);
      if (!/^\d{2}-\d{2}$/.test(mmdd)) continue;
      if (mmdd < startMmDd || mmdd > endMmDd) continue;

      const qty = Number(String(r.qtyRaw || '0').replace(/[^\d.-]/g, '')) || 0;
      const revTr = parseMoneyTr(r.revenueText);
      const isNoSell = /no sell/i.test(r.revenueText) || (qty === 0 && revTr === 0);
      const isIot = /iot|tai nghe|đồng hồ|watch|buds|enco|pad|tablet|phụ kiện/i.test(
        `${r.brandRaw} ${r.model}`
      );
      const unitPriceTr = qty > 0 ? Number((revTr / qty).toFixed(2)) : 0;

      scrapedForArchive.push({
        date: `${year}-${mmdd}`,
        shop: r.shop,
        channelGroup: r.channelGroup,
        reporter: r.reporter,
        brand: normalizeBrand(r.brandRaw),
        model: r.model,
        qty,
        revenueText: r.revenueText,
        revenueTr: revTr,
        unitPriceTr,
        isNoSell,
        isIot,
      });
    }

    // Luu va doc tu kho thang vinh vien (data/monthly/YYYY-MM.json) de KHONG BAO GIO MAT SO khi web app xoa du lieu cu!
    const yearMonth = `${year}-${month}`;
    const archived = mergeAndSaveMonthlyArchive({
      yearMonth,
      scrapedRows: scrapedForArchive,
      startDate,
      endDate,
    });

    const filteredRows = archived.rows.map((r) => {
      const qty = Number(r.qty || 0);
      const revTr = Number(r.revenueTr ?? r.revTr ?? 0);
      const isNoSell = Boolean(r.isNoSell) || (qty === 0 && revTr === 0);
      const isIot =
        Boolean(r.isIot) ||
        /iot|tai nghe|đồng hồ|watch|buds|enco|pad|tablet|phụ kiện/i.test(`${r.brand} ${r.model}`);
      const unitPriceTr = qty > 0 ? revTr / qty : 0;
      return {
        shop: r.shop || '',
        brand: normalizeBrand(r.brand),
        model: r.model || '',
        qty,
        revTr,
        unitPriceTr,
        isNoSell,
        isIot,
      };
    });

    const mergedPgShops = mergePgShopDirectories(pgShopDirectory, loadSavedPgShopDirectory());
    console.log(
      `[DanhGiaShop] Danh sach shop co PG sau khi gop: ${mergedPgShops.length} shop (live=${pgShopDirectory.length}), tong dong kho thang=${filteredRows.length}.`
    );

    return { startDate, endDate, pgShopDirectory: mergedPgShops, filteredRows };
  } finally {
    await browser.close();
  }
}

const MATRIX_BRANDS = ['OPPO', 'Samsung', 'Apple', 'Xiaomi', 'vivo', 'Realme', 'Honor', 'Tecno', 'Infinix', 'Khác'];

function emptyBrandBucket() {
  const out = {};
  for (const b of MATRIX_BRANDS) out[b] = { qty: 0, rev: 0 };
  out.IOT = { qty: 0, rev: 0 };
  return out;
}

function finalizeBrandBucket(bucket) {
  const out = {};
  for (const [k, v] of Object.entries(bucket)) {
    out[k] = { qty: v.qty, rev: Number(v.rev.toFixed(1)) };
  }
  return out;
}

function evaluatePgShops({ startDate, endDate, pgShopDirectory, filteredRows }) {
  const shopMap = new Map();

  for (const s of pgShopDirectory) {
    shopMap.set(s.shopName.toLowerCase(), {
      shopName: s.shopName,
      channelGroup: s.channelGroup,
      pgCount: s.pgCount,
      pgNames: s.pgNames,
      oppoQty: 0,
      oppoRevTr: 0,
      iotQty: 0,
      iotRevTr: 0,
      totalPhoneQty: 0,
      totalPhoneRevTr: 0,
      a7ProQty: 0,
      reno16Qty: 0,
      oppo1020Qty: 0,
      total1020Qty: 0,
      competitorRev: {},
      competitorQty: {},
      brands: emptyBrandBucket(),
      seg1020Brands: emptyBrandBucket(),
    });
  }

  // Khop tung dong bao so vao dung Shop co PG
  for (const r of filteredRows) {
    if (r.isNoSell || r.qty <= 0) continue;
    const rowShopLow = r.shop.toLowerCase();
    let target = shopMap.get(rowShopLow);
    if (!target) {
      // Tim khop gan dung neu ten shop co duoi/tien to
      for (const [k, v] of shopMap.entries()) {
        if (k.includes(rowShopLow) || rowShopLow.includes(k)) {
          target = v;
          break;
        }
      }
    }
    if (!target) continue; // Bo qua shop 0 PG

    const bKey = MATRIX_BRANDS.includes(r.brand) ? r.brand : 'Khác';

    if (r.isIot || r.brand === 'IOT') {
      target.iotQty += r.qty;
      target.iotRevTr += r.revTr;
      target.brands.IOT.qty += r.qty;
      target.brands.IOT.rev += r.revTr;
      continue;
    }

    // Luu full bang matrix TAT CA cac hang (gom ca Apple) cho bang giong anh mau
    target.brands[bKey].qty += r.qty;
    target.brands[bKey].rev += r.revTr;

    const is1020 = r.unitPriceTr >= 10 && r.unitPriceTr <= 20;
    if (is1020) {
      target.seg1020Brands[bKey].qty += r.qty;
      target.seg1020Brands[bKey].rev += r.revTr;
    }

    // Chi so sanh OPPO voi khoi Android (bo qua Apple) cho cham diem shop cu
    if (r.brand === 'Apple') continue;

    target.totalPhoneQty += r.qty;
    target.totalPhoneRevTr += r.revTr;

    if (is1020) target.total1020Qty += r.qty;

    if (r.brand === 'OPPO') {
      target.oppoQty += r.qty;
      target.oppoRevTr += r.revTr;
      if (is1020) target.oppo1020Qty += r.qty;
      if (/a7\s*pro/i.test(r.model)) target.a7ProQty += r.qty;
      if (/reno\s*16/i.test(r.model)) target.reno16Qty += r.qty;
    } else {
      target.competitorRev[r.brand] = (target.competitorRev[r.brand] || 0) + r.revTr;
      target.competitorQty[r.brand] = (target.competitorQty[r.brand] || 0) + r.qty;
    }
  }

  const allTotalsBucket = emptyBrandBucket();
  const seg1020TotalsBucket = emptyBrandBucket();

  const evaluated = Array.from(shopMap.values()).map((s) => {
    for (const k of Object.keys(allTotalsBucket)) {
      allTotalsBucket[k].qty += s.brands[k].qty;
      allTotalsBucket[k].rev += s.brands[k].rev;
      seg1020TotalsBucket[k].qty += s.seg1020Brands[k].qty;
      seg1020TotalsBucket[k].rev += s.seg1020Brands[k].rev;
    }

    const shareQty = s.totalPhoneQty > 0 ? (s.oppoQty / s.totalPhoneQty) * 100 : 0;
    const shareRev = s.totalPhoneRevTr > 0 ? (s.oppoRevTr / s.totalPhoneRevTr) * 100 : 0;

    // Tim doi thu manh nhat tai shop (theo doanh thu)
    let topCompetitor = null;
    for (const [brand, rev] of Object.entries(s.competitorRev)) {
      if (!topCompetitor || rev > topCompetitor.rev) {
        topCompetitor = { brand, rev, qty: s.competitorQty[brand] || 0 };
      }
    }

    // So sanh truc tiep OPPO vs vivo tai shop
    const vivoQty = s.competitorQty.vivo || 0;
    const vivoRevTr = Number((s.competitorRev.vivo || 0).toFixed(1));
    const diffVivoQty = s.oppoQty - vivoQty;
    const diffVivoRev = Number((s.oppoRevTr - vivoRevTr).toFixed(1));
    let vsVivoStatus = '⚖️ Ngang vivo';
    if (s.oppoRevTr > vivoRevTr || (s.oppoRevTr === vivoRevTr && s.oppoQty > vivoQty)) {
      vsVivoStatus = '✅ Cao hơn vivo';
    } else if (s.oppoRevTr < vivoRevTr || (s.oppoRevTr === vivoRevTr && s.oppoQty < vivoQty)) {
      vsVivoStatus = '🔻 Thấp hơn vivo';
    }

    // Phan loai xep hang shop
    let grade = '🟡 Cần đẩy';
    if (s.oppoQty === 0 || shareRev < 18) {
      grade = '🔴 Báo động';
    } else if (shareRev >= 30 && s.oppoQty >= 3) {
      grade = '🟢 Tốt';
    }

    return {
      ...s,
      brands: finalizeBrandBucket(s.brands),
      seg1020Brands: finalizeBrandBucket(s.seg1020Brands),
      shareQty: Number(shareQty.toFixed(1)),
      shareRev: Number(shareRev.toFixed(1)),
      topCompetitor,
      vivoQty,
      vivoRevTr,
      diffVivoQty,
      diffVivoRev,
      vsVivoStatus,
      grade,
    };
  });

  // Sap xep theo doanh thu OPPO giam dan
  evaluated.sort((a, b) => b.oppoRevTr - a.oppoRevTr);

  const summarizeBucket = (bucket) => {
    const finalized = finalizeBrandBucket(bucket);
    let totalAllQty = 0, totalAllRev = 0, totalAndroidQty = 0, totalAndroidRev = 0;
    for (const b of MATRIX_BRANDS) {
      totalAllQty += finalized[b].qty;
      totalAllRev += finalized[b].rev;
      if (b !== 'Apple') {
        totalAndroidQty += finalized[b].qty;
        totalAndroidRev += finalized[b].rev;
      }
    }
    const oq = finalized.OPPO.qty;
    const orv = finalized.OPPO.rev;
    return {
      brands: finalized,
      totalAllQty,
      totalAllRev: Number(totalAllRev.toFixed(1)),
      totalAndroidQty,
      totalAndroidRev: Number(totalAndroidRev.toFixed(1)),
      oppoShareQtyAll: totalAllQty > 0 ? Number(((oq / totalAllQty) * 100).toFixed(1)) : 0,
      oppoShareRevAll: totalAllRev > 0 ? Number(((orv / totalAllRev) * 100).toFixed(1)) : 0,
      oppoShareQtyAndroid: totalAndroidQty > 0 ? Number(((oq / totalAndroidQty) * 100).toFixed(1)) : 0,
      oppoShareRevAndroid: totalAndroidRev > 0 ? Number(((orv / totalAndroidRev) * 100).toFixed(1)) : 0,
    };
  };

  return {
    startDate,
    endDate,
    shops: evaluated,
    matrixBrands: MATRIX_BRANDS,
    matrixTotals: summarizeBucket(allTotalsBucket),
    seg1020Totals: summarizeBucket(seg1020TotalsBucket),
  };
}

async function generateShopCoaching(result) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return '';

  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  const prompt = `Bạn là Agent Đánh Giá Siêu Thị cho anh Thái (SALE OPPO Đồng Tháp).
Dưới đây là kết quả lũy kế từ ${result.startDate} đến ${result.endDate} của TẤT CẢ các shop có PG:
${JSON.stringify(
  result.shops.map((s) => ({
    shop: s.shopName,
    pgCount: s.pgCount,
    grade: s.grade,
    oppoQty: s.oppoQty,
    oppoRevTr: Number(s.oppoRevTr.toFixed(1)),
    shareRev: `${s.shareRev}%`,
    shareQty: `${s.shareQty}%`,
    a7Pro: s.a7ProQty,
    reno16: s.reno16Qty,
    vsVivo: `${s.vsVivoStatus} (vivo: ${s.vivoQty} máy / ${s.vivoRevTr} tr)`,
    topCompetitor: s.topCompetitor,
  })),
  null,
  2
)}

Hãy viết 4 gạch đầu dòng NHẬN XÉT & HÀNH ĐỘNG (tiếng Việt sắc bén, ngắn gọn, KHÔNG bịa số, CHỈ so sánh OPPO với các hãng Android — KHÔNG nhắc tới Apple):
1. Khen ngợi 1-2 shop có PG làm tốt nhất.
2. Điểm mặt rõ các shop có PG đang THẤP HƠN vivo (hoặc báo động đỏ) và mức chênh lệch.
3. Gợi ý cụ thể việc nhắc PG về 2 model A7 Pro & Reno 16 tại các shop yếu.
Chỉ dùng dấu gạch đầu dòng "• " và văn bản thuần.`;

  try {
    const res = await ai.models.generateContent({ model, contents: prompt });
    return (res.text || '').trim();
  } catch (err) {
    console.error('[Gemini ShopEval] Loi:', err.message);
    return '';
  }
}

function buildTelegramReport(result, coaching, mode = 'morning') {
  const periodStr = `${formatDateVN(result.startDate)} → ${formatDateVN(result.endDate)}`;
  const goodCount = result.shops.filter((s) => s.grade.includes('Tốt')).length;
  const warnCount = result.shops.filter((s) => s.grade.includes('Cần đẩy')).length;
  const redCount = result.shops.filter((s) => s.grade.includes('Báo động')).length;
  const beatVivoCount = result.shops.filter((s) => s.vsVivoStatus.includes('Cao hơn')).length;
  const loseVivoCount = result.shops.filter((s) => s.vsVivoStatus.includes('Thấp hơn')).length;
  const slotLabel = mode === 'evening' ? '🌙 21H TỐI' : '☀️ 08H SÁNG';

  const shopBlocks = result.shops
    .map((s, idx) => {
      const compText = s.topCompetitor
        ? `Đối thủ Android lớn nhất: ${s.topCompetitor.brand} (${s.topCompetitor.qty} máy · ${fmtMoneyTr(
            s.topCompetitor.rev
          )})`
        : 'Chưa có đối thủ Android phát sinh số';
      const heroText = `A7 Pro: <b>${s.a7ProQty}</b> · Reno 16: <b>${s.reno16Qty}</b>`;
      const signQty = s.diffVivoQty > 0 ? `+${s.diffVivoQty}` : `${s.diffVivoQty}`;
      const signRev = s.diffVivoRev > 0 ? `+${s.diffVivoRev}` : `${s.diffVivoRev}`;
      const vivoLine = `⚔️ So với vivo: <b>${s.vsVivoStatus}</b> (vivo: ${s.vivoQty} máy · ${fmtMoneyTr(
        s.vivoRevTr
      )} | Chênh: ${signQty} máy, ${signRev} tr)`;
      return [
        `${idx + 1}. ${s.grade} <b>${escapeHtml(s.shopName)}</b> <i>(${s.pgCount} PG)</i>`,
        `   • OPPO: <b>${s.oppoQty} máy</b> (Share SL Android: ${s.shareQty}%) | <b>${fmtMoneyTr(
          s.oppoRevTr
        )}</b> (Share DT Android: <b>${s.shareRev}%</b>)`,
        `   • ${vivoLine}`,
        `   • ${heroText} | ${escapeHtml(compText)}`,
      ].join('\n');
    })
    .join('\n\n');

  return [
    `🏪 <b>[AGENT ĐÁNH GIÁ SIÊU THỊ · ${slotLabel}] SHOP CÓ PG — SO VỚI ANDROID</b>`,
    `📅 Lũy kế: <b>${escapeHtml(periodStr)}</b> · ⏱ Cập nhật: ${escapeHtml(getVietnamTimestamp())}`,
    `📌 Tổng: <b>${result.shops.length} shop có PG</b> (🟢 Tốt: ${goodCount} · 🟡 Cần đẩy: ${warnCount} · 🔴 Báo động: ${redCount})`,
    `⚔️ <b>OPPO vs vivo:</b> ✅ Cao hơn: <b>${beatVivoCount} shop</b> · 🔻 Thấp hơn: <b>${loseVivoCount} shop</b>`,
    '',
    shopBlocks || '<i>(Không tìm thấy shop có PG)</i>',
    '',
    coaching ? `🤖 <b>Đánh giá & Hành động ưu tiên:</b>\n${escapeHtml(coaching)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export { evaluatePgShops };

async function main() {
  const args = process.argv.slice(2);
  const rawMode = args.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'auto';
  const vnHour = getVietnamHour();
  const modeArg = rawMode === 'auto' ? (vnHour >= 20 ? 'evening' : 'morning') : rawMode;
  const dateArg = args.find((a) => a.startsWith('--end-date='))?.split('=')[1];
  const defaultOffset = modeArg === 'evening' ? 0 : -1;
  const endDate = dateArg || getVietnamDate(defaultOffset);

  console.log(`[Agent Danh Gia Shop] Bat dau chay mode=${modeArg}, danh gia cac shop co PG (01 -> ${endDate})...`);
  const raw = await fetchPgShopsAndMonthlyHistory(endDate);
  const result = evaluatePgShops(raw);
  const coaching = await generateShopCoaching(result);

  saveDashboardJson('danh-gia-shop.json', {
    agent: 'Agent Đánh Giá Siêu Thị',
    mode: modeArg,
    updatedAt: getVietnamTimestamp(),
    updatedAtIso: new Date().toISOString(),
    startDate: result.startDate,
    endDate: result.endDate,
    periodLabel: `${formatDateVN(result.startDate)} → ${formatDateVN(result.endDate)}`,
    matrixBrands: result.matrixBrands,
    matrixTotals: result.matrixTotals,
    seg1020Totals: result.seg1020Totals,
    shops: result.shops,
    coaching,
  });

  if (shouldSendTelegram()) {
    const html = buildTelegramReport(result, coaching, modeArg);
    await sendTelegramMessage(html);
    console.log('[Agent Danh Gia Shop] Da gui danh gia tung shop co PG thanh cong qua Telegram!');
  } else {
    console.log('[Agent Danh Gia Shop] Da xuat Dashboard JSON (bo qua Telegram).');
  }
}

main().catch(async (err) => {
  console.error('[Agent Danh Gia Shop] Loi:', err);
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_ALLOWED_CHAT_ID) {
    await sendTelegramMessage(
      `⚠️ <b>[AGENT ĐÁNH GIÁ SIÊU THỊ] Gặp lỗi:</b>\n<code>${escapeHtml(err.message)}</code>`
    ).catch(() => {});
  }
  process.exit(1);
});
