import { chromium } from 'playwright';

const DEFAULT_URL = 'https://dashboard-535cb.web.app/';

function parseStorageState() {
  const b64 = process.env.DASHBOARD_STORAGE_STATE_B64;
  if (!b64) return undefined;
  try {
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch (err) {
    console.warn('[Scraper] Khong doc duoc DASHBOARD_STORAGE_STATE_B64:', err.message);
    return undefined;
  }
}

async function ensureLoggedIn(page) {
  const navSelector = 'nav[aria-label="Chuyển mục nghiệp vụ Sale"]';
  const isAlreadyIn = await page.locator(navSelector).isVisible().catch(() => false);
  if (isAlreadyIn) return;

  const role = (process.env.DASHBOARD_ROLE || 'SALE').trim();
  const username = (process.env.DASHBOARD_USERNAME || '').trim();
  const password = (process.env.DASHBOARD_PASSWORD || '').trim();

  // 1. Bam nut vai tro (uu tien nut hien thi "VAO SALE" hoac aria-label chua SALE)
  const roleBtn = page
    .locator(
      `button:has-text("VÀO ${role}"):visible, button[aria-label*="${role}"]:visible, button:has-text("${role}"):visible`
    )
    .first();
  if (await roleBtn.isVisible({ timeout: 10000 }).catch(() => false)) {
    const btnText = (await roleBtn.innerText().catch(() => role)).trim();
    console.log(`[Scraper] Bam nut vai tro: ${btnText}`);
    await roleBtn.click();
    await page.locator('input:visible').first().waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1000);
  } else {
    console.log('[Scraper] Khong thay nut vai tro hien thi!');
  }

  // Kiem tra lai xem da vao thang chua (truong hop phien cu con hieu luc)
  if (await page.locator(navSelector).isVisible().catch(() => false)) return;

  if (!username) {
    throw new Error('Can DASHBOARD_USERNAME (Ma NV / Email) de dang nhap portal SALE.');
  }

  const debugInputs = await page
    .evaluate(() =>
      Array.from(document.querySelectorAll('input, button'))
        .slice(0, 20)
        .map((el) => ({
          tag: el.tagName,
          type: el.getAttribute('type'),
          placeholder: el.getAttribute('placeholder'),
          text: (el.innerText || '').trim().slice(0, 40),
        }))
    )
    .catch(() => []);
  console.log('[Scraper] Form sau khi bam vai tro:', JSON.stringify(debugInputs));

  // 2. Dien tai khoan / ma nhan vien
  const userInput = page
    .locator('input[placeholder*="mã nhân viên" i]:visible, input[type="text"]:visible')
    .first();

  if (await userInput.isVisible({ timeout: 6000 }).catch(() => false)) {
    console.log('[Scraper] Dien ma nhan vien...');
    await userInput.fill(username);
  }

  // 3. Dien mat khau
  const passInput = page
    .locator('input[placeholder*="mật khẩu" i]:visible, input[type="password"]:visible')
    .first();
  if (await passInput.isVisible({ timeout: 3000 }).catch(() => false)) {
    if (!password) {
      throw new Error('Form dang nhap yeu cau mat khau nhung chua cau hinh DASHBOARD_PASSWORD.');
    }
    console.log('[Scraper] Dien mat khau...');
    await passInput.fill(password);
  }

  // 4. Bam nut submit DANG NHAP SALE
  const submitBtn = page
    .locator('button[type="submit"]:visible, button:has-text("ĐĂNG NHẬP"):visible')
    .first();
  if (await submitBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
    console.log('[Scraper] Bam nut DANG NHAP...');
    await submitBtn.click();
  } else {
    await page.keyboard.press('Enter');
  }

  // 5. Cho vao giao dien SALE thanh cong
  try {
    await page.locator(navSelector).waitFor({ state: 'visible', timeout: 25000 });
  } catch (err) {
    await page.screenshot({ path: 'debug-login-failed.png', fullPage: true }).catch(() => {});
    throw new Error(
      `Dang nhap khong thanh cong vao dashboard SALE (da luu anh debug-login-failed.png): ${err.message}`
    );
  }
}

async function selectDateOnDashboard(page, targetDate) {
  // Chon ky bao cao "Ngay" neu co
  const dayBtn = page.locator('[aria-label="Bộ lọc thời gian của Sale"] button:has-text("Ngày")').first();
  if (await dayBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await dayBtn.click();
    await page.waitForTimeout(500);
  }

  const dateInput = page.locator('input#sale-report-date-picker').first();
  if (await dateInput.isVisible({ timeout: 4000 }).catch(() => false)) {
    const currentVal = await dateInput.inputValue().catch(() => '');
    if (currentVal !== targetDate) {
      await dateInput.fill(targetDate);
      await dateInput.dispatchEvent('change');
      await page.waitForTimeout(2500);
    }
  }
}

async function scrapeKetQuaTab(page, targetDate) {
  const tabBtn = page.locator('nav[aria-label="Chuyển mục nghiệp vụ Sale"] button:has-text("Kết Quả")').first();
  if (await tabBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
    await tabBtn.click();
    await page.waitForTimeout(1500);
  }

  await selectDateOnDashboard(page, targetDate);

  // Cho bang so lieu Firestore tai xong
  await page.locator('main table tbody tr').first().waitFor({ state: 'visible', timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(1500);

  // Dam bao che do xem bang la "So lieu (DT & S.O)"
  const numModeBtn = page.locator('button:has-text("Số liệu (DT & S.O)")').first();
  if (await numModeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await numModeBtn.click();
    await page.waitForTimeout(800);
  }

  return await page.evaluate(() => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

    // 1. KPI Summary Cards
    const kpiContainer = document.querySelector(
      '[aria-label="Tổng quan số liệu Doanh Thu, S.O, Tiến độ Target và Share OPPO"]'
    );
    const kpiCards = kpiContainer
      ? Array.from(kpiContainer.children).map((el) => clean(el.innerText))
      : [];

    // 2. Bang so lieu ngay (Bang dau tien trong main)
    const dailyTable = document.querySelectorAll('main table')[0];
    const headers = [];
    const teamTotals = [];
    const weakShops = [];

    if (dailyTable) {
      dailyTable.querySelectorAll('thead tr th').forEach((th) => {
        headers.push(clean(th.innerText));
      });

      const rows = Array.from(dailyTable.querySelectorAll('tbody tr'));
      const totalRow =
        rows.find((tr) => clean(tr.innerText).includes('TỔNG TEAM')) || rows[rows.length - 1];

      if (totalRow) {
        const cells = Array.from(totalRow.querySelectorAll('td'));
        cells.forEach((td, idx) => {
          if (idx < 2) return; // Bo qua cot Shop/Nhan Su va Kenh-Nhom
          const headerName = headers[idx] || `Col_${idx}`;
          const divs = Array.from(td.querySelectorAll('div')).map((d) => clean(d.innerText)).filter(Boolean);
          const fullText = clean(td.innerText);
          const revenueText = divs[0] || fullText;
          const soLine = divs.find((d) => /S\.O/i.test(d)) || divs[1] || '';
          const soMatch = soLine.match(/(\d+(?:[.,]\d+)?)/);
          const soCount = soMatch ? Number(soMatch[1].replace(',', '.')) : 0;
          const isOppoLower =
            td.className.includes('red') ||
            Boolean(td.querySelector('[class*="red"]'));

          teamTotals.push({
            brand: headerName,
            revenueText,
            soText: soLine || `S.O: ${soCount}`,
            soCount,
            isOppoLower,
          });
        });
      }

      // Tim cac Shop bi chu do (OPPO thap hon hang khac)
      rows.forEach((tr) => {
        const cls = tr.className || '';
        const text = clean(tr.innerText);
        if (!text || text.includes('TỔNG TEAM') || text.includes('↳ PG')) return;
        const cells = Array.from(tr.querySelectorAll('td'));
        if (cells.length < 6) return;
        const shopName = clean(cells[0].innerText);
        const oppoCell = clean(cells[2]?.innerText);
        const beatingBrands = [];
        cells.forEach((td, idx) => {
          if (idx < 5 || idx === cells.length - 1) return; // Chi xet cac hang doi thu
          if (td.className.includes('red') || td.querySelector('[class*="red"]')) {
            beatingBrands.push(`${headers[idx]}: ${clean(td.innerText)}`);
          }
        });
        if (beatingBrands.length > 0) {
          weakShops.push({
            shopName,
            oppoSummary: oppoCell,
            beatingBrands,
          });
        }
      });
    }

    // 3. Bieu do Doanh Thu & S.O theo hang (de lay % thi phan chinh xac)
    const parseChartSection = (headingKeyword) => {
      const allTextNodes = Array.from(document.querySelectorAll('h2, h3, h4, p, div'));
      const anchor = allTextNodes.find((el) => {
        const t = clean(el.innerText);
        return t.startsWith(headingKeyword) && el.children.length <= 2;
      });
      if (!anchor) return [];
      const container = anchor.parentElement;
      if (!container) return [];
      const items = [];
      container.querySelectorAll('div.flex.items-center.justify-between').forEach((row) => {
        const parts = Array.from(row.children).map((c) => clean(c.innerText)).filter(Boolean);
        if (parts.length >= 2) {
          items.push({ brand: parts[0], value: parts[1] });
        }
      });
      return items;
    };

    const revenueShareByBrand = parseChartSection('a) Tổng hợp Doanh Thu theo Hãng');
    const soShareByBrand = parseChartSection('a) Sản lượng S.O (Máy) theo Hãng');

    const datePickerVal = document.querySelector('input#sale-report-date-picker')?.value || '';

    return {
      dateDisplayed: datePickerVal,
      kpiCards,
      headers,
      teamTotals,
      revenueShareByBrand,
      soShareByBrand,
      weakShops,
    };
  });
}

async function scrapeBaoSoTab(page, targetDate) {
  const tabBtn = page.locator('nav[aria-label="Chuyển mục nghiệp vụ Sale"] button:has-text("Báo số")').first();
  if (await tabBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
    await tabBtn.click();
    await page.waitForTimeout(1500);
  }

  // Kiem tra neu tab Bao so cung co date picker
  const dateInput = page.locator('input#sale-report-date-picker').first();
  if (await dateInput.isVisible({ timeout: 2000 }).catch(() => false)) {
    const currentVal = await dateInput.inputValue().catch(() => '');
    if (currentVal !== targetDate) {
      await dateInput.fill(targetDate);
      await dateInput.dispatchEvent('change');
      await page.waitForTimeout(2000);
    }
  }

  // Bam nut "DS Chua Bao" de mo danh sach chi tiet PG & Shop chua bao so
  const dsBtn = page.locator('button:has-text("DS Chưa Báo")').first();
  if (await dsBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
    await dsBtn.click();
    await page.waitForTimeout(800);
  }

  // Bam mo "Lich su bao so" de dem chinh xac so luong OPPO A7 Pro & OPPO Reno 16 trong ngay
  const historyToggle = page.locator('main button:has-text("Lịch sử báo số")').first();
  if (await historyToggle.isVisible({ timeout: 4000 }).catch(() => false)) {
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
        .waitFor({ state: 'visible', timeout: 8000 })
        .catch(() => {});
      await page.waitForTimeout(600);
    }
  }

  return await page.evaluate(() => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const parseMoneyTr = (raw = '') => {
      const s = String(raw || '').toLowerCase().trim();
      if (!s || s.includes('no sell')) return 0;
      const ty = s.match(/(-?\d+(?:[.,]\d+)?)\s*t[ỷy]/);
      if (ty) return Number(ty[1].replace(',', '.')) * 1000;
      const tr = s.match(/(-?\d+(?:[.,]\d+)?)\s*tr/);
      if (tr) return Number(tr[1].replace(',', '.'));
      const k = s.match(/(-?\d+(?:[.,]\d+)?)\s*(?:k|nghìn)/);
      if (k) return Number(k[1].replace(',', '.')) / 1000;
      return 0;
    };

    // 1. Lay dong tien do tu khung Canh bao bao so
    const allParagraphs = Array.from(document.querySelectorAll('p, div, span'));
    const progressEl = allParagraphs.find((el) => {
      const t = clean(el.innerText);
      return t.startsWith('Tiến độ:') && t.includes('PGs') && el.children.length <= 3;
    });
    const progressText = progressEl ? clean(progressEl.innerText) : '';

    // 2. Lay danh sach PG chua bao so (cac button trong khung max-h-36)
    const unreportedPGs = [];
    const listBox = document.querySelector('div.max-h-36');
    if (listBox) {
      listBox.querySelectorAll('button').forEach((btn) => {
        const strong = clean(btn.querySelector('strong')?.innerText);
        const full = clean(btn.innerText);
        if (strong) {
          const shop = clean(full.replace(strong, '').replace(/^[·\-:\s]+/, ''));
          unreportedPGs.push({ name: strong, shop });
        } else if (full) {
          unreportedPGs.push({ name: full, shop: '' });
        }
      });
    }

    // 3. Lay danh sach Shop 0 PG chua bao so
    const unreportedZeroPgShops = [];
    if (listBox) {
      listBox.querySelectorAll('div.bg-amber-50, div[class*="amber"]').forEach((el) => {
        const name = clean(el.innerText);
        if (name) unreportedZeroPgShops.push(name);
      });
    }

    // 4. Backup: doc trang thai [DA BAO] / [CHUA BAO] tu dropdown select#sale-shop-selector
    const reportedShops = [];
    const unreportedShopsFromDropdown = [];
    const shopSelect = document.querySelector('select#sale-shop-selector');
    if (shopSelect) {
      Array.from(shopSelect.options).forEach((opt) => {
        const t = clean(opt.textContent);
        if (t.includes('[ĐÃ BÁO]')) reportedShops.push(t);
        else if (t.includes('[CHƯA BÁO]')) unreportedShopsFromDropdown.push(t);
      });
    }

    // 5. Dem so luong OPPO A7 Pro & OPPO Reno 16 tu bang Lich su bao so ngay
    const heroModels = {
      a7Pro: { qty: 0, revTr: 0, details: [] },
      reno16: { qty: 0, revTr: 0, details: [] },
    };
    const historyTable = document.querySelector('main table.w-full.text-left.border-collapse');
    if (historyTable) {
      Array.from(historyTable.querySelectorAll('tbody tr')).forEach((tr) => {
        const tds = Array.from(tr.querySelectorAll('td')).map((td) => clean(td.innerText));
        if (tds.length < 8) return;
        const shop = tds[1];
        const brand = tds[4];
        const model = tds[5];
        const qty = Number(String(tds[6] || '0').replace(/[^\d.-]/g, '')) || 0;
        const revTr = parseMoneyTr(tds[7]);
        if (!/oppo/i.test(brand) || qty <= 0) return;

        if (/a7\s*pro/i.test(model)) {
          heroModels.a7Pro.qty += qty;
          heroModels.a7Pro.revTr = Number((heroModels.a7Pro.revTr + revTr).toFixed(2));
          heroModels.a7Pro.details.push(`${model} (${qty}) - ${shop}`);
        } else if (/reno\s*16/i.test(model)) {
          heroModels.reno16.qty += qty;
          heroModels.reno16.revTr = Number((heroModels.reno16.revTr + revTr).toFixed(2));
          heroModels.reno16.details.push(`${model} (${qty}) - ${shop}`);
        }
      });
    }

    return {
      progressText,
      unreportedPGs,
      unreportedZeroPgShops,
      reportedShopsCount: reportedShops.length,
      unreportedShopsFromDropdown,
      heroModels,
    };
  });
}

export async function fetchDashboardData({ targetDate, includeMissingCheck = true } = {}) {
  const url = process.env.DASHBOARD_URL || DEFAULT_URL;
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      locale: 'vi-VN',
      timezoneId: 'Asia/Ho_Chi_Minh',
      storageState: parseStorageState(),
    });

    const page = await context.newPage();
    console.log(`[Scraper] Dang mo ${url}...`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page
      .locator(
        'nav[aria-label="Chuyển mục nghiệp vụ Sale"]:visible, button:has-text("VÀO SALE"):visible, button[aria-label*="SALE"]:visible'
      )
      .first()
      .waitFor({ state: 'visible', timeout: 25000 })
      .catch(() => {});
    await page.waitForTimeout(1500);

    await ensureLoggedIn(page);

    const ketQua = await scrapeKetQuaTab(page, targetDate);
    const baoSo = includeMissingCheck ? await scrapeBaoSoTab(page, targetDate) : null;

    return {
      fetchedAt: new Date().toISOString(),
      targetDate,
      url,
      ketQua,
      baoSo,
    };
  } finally {
    await browser.close();
  }
}
