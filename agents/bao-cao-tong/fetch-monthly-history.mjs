import { chromium } from 'playwright';

const DEFAULT_URL = 'https://dashboard-535cb.web.app/';

function parseVietnameseMoneyToMillions(raw = '') {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.includes('no sell')) return 0;

  // "1.61 tỷ" / "1,61 tỷ"
  const tyMatch = s.match(/(-?\d+(?:[.,]\d+)?)\s*t[ỷy]/);
  if (tyMatch) {
    return Number(tyMatch[1].replace(',', '.')) * 1000;
  }

  // "18 tr" / "4.5 tr"
  const trMatch = s.match(/(-?\d+(?:[.,]\d+)?)\s*tr/);
  if (trMatch) {
    return Number(trMatch[1].replace(',', '.'));
  }

  // "500 k" / "500 nghìn"
  const kMatch = s.match(/(-?\d+(?:[.,]\d+)?)\s*(?:k|nghìn|nghin)/);
  if (kMatch) {
    return Number(kMatch[1].replace(',', '.')) / 1000;
  }

  // "12.990.000 đ" hoac so nguyen VND
  const digits = s.replace(/[^\d]/g, '');
  if (digits) {
    const val = Number(digits);
    return val >= 10000 ? val / 1_000_000 : val;
  }
  return 0;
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

export async function fetchMonthlySubmissions({ endDate }) {
  // endDate: YYYY-MM-DD (mac dinh ngay -1)
  const [year, month, day] = endDate.split('-');
  const startDate = `${year}-${month}-01`;
  const endMmDd = `${month}-${day}`;
  const startMmDd = `${month}-01`;

  const url = process.env.DASHBOARD_URL || DEFAULT_URL;
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      locale: 'vi-VN',
      timezoneId: 'Asia/Ho_Chi_Minh',
    });

    const page = await context.newPage();
    console.log(`[BaoCaoTong] Dang mo ${url}...`);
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

    // 1. Chuyen sang tab "Bao so"
    const baoSoBtn = page
      .locator('nav[aria-label="Chuyển mục nghiệp vụ Sale"] button:has-text("Báo số")')
      .first();
    await baoSoBtn.click();
    await page.waitForTimeout(1200);

    // 2. Dat moc thoi gian = endDate (ngay -1) va chon Ky Bao Cao = "Thang"
    const dateInput = page.locator('input#sale-report-date-picker').first();
    if (await dateInput.isVisible({ timeout: 5000 }).catch(() => false)) {
      await dateInput.fill(endDate);
      await dateInput.dispatchEvent('change');
      await page.waitForTimeout(1000);
    }

    const monthBtn = page
      .locator('[aria-label="Bộ lọc thời gian của Sale"] button:has-text("Tháng")')
      .first();
    if (await monthBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      console.log('[BaoCaoTong] Chuyen bo loc sang ky Thang...');
      await monthBtn.click();
      await page.waitForTimeout(2500);
    }

    // 3. Mo rong bang "Lich su bao so"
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
      await page.waitForTimeout(1200);
    }

    // Dam bao loc nguoi bao la "Tat ca" va nhom la "Tat ca"
    const allReporterBtn = page.locator('button:has-text("Tất cả (")').first();
    if (await allReporterBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
      await allReporterBtn.click();
      await page.waitForTimeout(500);
    }

    // 4. Quet toan bo dong trong bang Lich su bao so
    const rawRows = await page.evaluate(() => {
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const table = document.querySelector('main table.w-full.text-left.border-collapse');
      if (!table) return [];

      const rows = Array.from(table.querySelectorAll('tbody tr'));
      return rows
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

    console.log(`[BaoCaoTong] Doc duoc ${rawRows.length} dong tho tu Lich su bao so.`);

    // 5. Chuan hoa & loc dung khoang ngay 01 -> endDate (ngay -1)
    const normalized = [];
    for (const r of rawRows) {
      // Kiem tra dinh dang MM-DD hoac YYYY-MM-DD
      let mmdd = r.dateMmDd;
      if (/^\d{4}-\d{2}-\d{2}$/.test(mmdd)) mmdd = mmdd.slice(5);
      if (/^\d{2}-\d{2}$/.test(mmdd)) {
        if (mmdd < startMmDd || mmdd > endMmDd) continue;
      }

      const fullDate = /^\d{2}-\d{2}$/.test(mmdd) ? `${year}-${mmdd}` : r.dateMmDd;
      const qty = Number(String(r.qtyRaw || '0').replace(/[^\d.-]/g, '')) || 0;
      const revenueTr = parseVietnameseMoneyToMillions(r.revenueText);
      const isNoSell = /no sell/i.test(r.revenueText) || (qty === 0 && revenueTr === 0);
      const isIot = /iot|tai nghe|đồng hồ|watch|buds|enco|pad|tablet|phụ kiện/i.test(
        `${r.brandRaw} ${r.model}`
      );
      const unitPriceTr = qty > 0 ? Number((revenueTr / qty).toFixed(2)) : 0;

      // Lam sach ten nguoi bao (bo tien to "Nhan Vien" / "Sale" dinh lien)
      const reporterClean = r.reporter
        .replace(/^Nhân Viên\s*/i, 'NV: ')
        .replace(/^Sale\s*/i, 'Sale: ')
        .trim();

      normalized.push({
        date: fullDate,
        shop: r.shop,
        channelGroup: r.channelGroup,
        reporter: reporterClean,
        brand: r.brandRaw,
        model: r.model,
        qty,
        revenueText: r.revenueText,
        revenueTr: Number(revenueTr.toFixed(2)),
        unitPriceTr,
        isIot,
        isNoSell,
      });
    }

    console.log(
      `[BaoCaoTong] Sau khi loc khoang ${startDate} -> ${endDate}: con ${normalized.length} dong hop le.`
    );

    return {
      fetchedAt: new Date().toISOString(),
      startDate,
      endDate,
      rows: normalized,
    };
  } finally {
    await browser.close();
  }
}
