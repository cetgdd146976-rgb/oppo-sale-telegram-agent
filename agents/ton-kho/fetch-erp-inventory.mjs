import { chromium } from 'playwright';

const ERP_INVENTORY_URL = 'https://center.erp-portal.vn/timing/store-inventory';

function parseRawCookieHeader(cookieHeader = '') {
  return cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const eqIdx = part.indexOf('=');
      if (eqIdx === -1) return null;
      return {
        name: part.slice(0, eqIdx).trim(),
        value: part.slice(eqIdx + 1).trim(),
        domain: 'center.erp-portal.vn',
        path: '/',
      };
    })
    .filter(Boolean);
}

function parseStorageState() {
  const b64 = process.env.ERP_STORAGE_STATE_B64;
  if (!b64) return undefined;
  try {
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch (err) {
    console.warn('[ERP] Khong doc duoc ERP_STORAGE_STATE_B64:', err.message);
    return undefined;
  }
}

async function scrapeDrilldown(page, badgeLocator) {
  try {
    // Go backdrop chan click va xoa #temp_table truoc khi bam (khong an display de modal hien binh thuong)
    await page.evaluate(() => {
      document.querySelectorAll('.modal-backdrop').forEach((el) => el.remove());
      document.body.classList.remove('modal-open');
      const tmp = document.querySelector('#temp_table');
      if (tmp) tmp.innerHTML = '';
    });

    await badgeLocator.click({ force: true, timeout: 6000 });
    await page
      .locator('#temp_table table.table tbody tr')
      .first()
      .waitFor({ state: 'attached', timeout: 3500 })
      .catch(() => {});
    await page.waitForTimeout(200);

    const items = await page.evaluate(() => {
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const rows = Array.from(document.querySelectorAll('#temp_table table.table tbody tr'));
      const out = [];
      for (const tr of rows) {
        const tds = Array.from(tr.querySelectorAll('td')).map((td) => clean(td.innerText));
        if (tds.length >= 3) {
          const qty = Number(String(tds[2]).replace(/[^\d.-]/g, '')) || 0;
          out.push({
            model: tds[0],
            color: tds[1],
            qty,
          });
        }
      }
      return out;
    });

    return items;
  } catch (err) {
    console.warn('[ERP] Bo qua 1 drilldown loi:', err.message);
    return [];
  }
}

async function scrapeCurrentPageStores(page) {
  const storesOnPage = await page.evaluate(() => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const toNum = (s) => {
      const m = String(s || '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
      return m ? Number(m[0]) : 0;
    };

    const rows = Array.from(document.querySelectorAll('table.table tbody tr'));
    return rows
      .map((tr, rowIndex) => {
        const tds = Array.from(tr.querySelectorAll('td'));
        if (tds.length < 7) return null;
        const link = tds[0].querySelector('a.store_name');
        const storeName = clean(link ? link.innerText : tds[0].innerText);
        if (!storeName) return null;

        return {
          rowIndex,
          storeId: link?.getAttribute('store_id') || '',
          storeName,
          province: clean(tds[1].innerText),
          area: clean(tds[2].innerText),
          inTransit: toNum(tds[3].innerText),
          currentStock: toNum(tds[4].innerText),
          avgActivated7d: toNum(tds[5].innerText),
          estimatedDays: clean(tds[6].innerText) ? toNum(tds[6].innerText) : null,
        };
      })
      .filter(Boolean);
  });

  // Lay chi tiet Model ton (btn_type=2) & Model dang ve (btn_type=3) cho tung shop
  for (const store of storesOnPage) {
    const row = page.locator('table.table tbody tr').nth(store.rowIndex);

    if (store.currentStock > 0) {
      const invBadge = row.locator('span.inventory[btn_type="2"]').first();
      if (await invBadge.isVisible().catch(() => false)) {
        store.stockModels = await scrapeDrilldown(page, invBadge);
      } else {
        store.stockModels = [];
      }
    } else {
      store.stockModels = [];
    }

    if (store.inTransit > 0) {
      const transitBadge = row.locator('span.sellin[btn_type="3"]').first();
      if (await transitBadge.isVisible().catch(() => false)) {
        store.inTransitModels = await scrapeDrilldown(page, transitBadge);
      } else {
        store.inTransitModels = [];
      }
    } else {
      store.inTransitModels = [];
    }
  }

  return storesOnPage;
}

export async function fetchErpInventory() {
  const url = process.env.ERP_INVENTORY_URL || ERP_INVENTORY_URL;
  const rawCookie = (process.env.ERP_COOKIE || '').trim();
  const storageState = parseStorageState();

  if (!rawCookie && !storageState) {
    throw new Error(
      'Chua cau hinh ERP_COOKIE (hoac ERP_STORAGE_STATE_B64). Hay dan cookie phien dang nhap ERP hop le vao GitHub Secret ERP_COOKIE.'
    );
  }

  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      locale: 'vi-VN',
      timezoneId: 'Asia/Ho_Chi_Minh',
      storageState,
    });

    if (rawCookie) {
      const cookies = parseRawCookieHeader(rawCookie);
      if (cookies.length > 0) {
        await context.addCookies(cookies);
      }
    }

    const page = await context.newPage();
    console.log(`[ERP] Dang mo ${url}...`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(1500);

    // Kiem tra neu ERP chuyen ve trang login (phien het han / can reCAPTCHA)
    if (page.url().includes('/user/login')) {
      await page.screenshot({ path: 'debug-erp-login.png', fullPage: true }).catch(() => {});
      throw new Error(
        'PHIEN_ERP_HET_HAN: Phien dang nhap ERP da het han (ERP chuyen ve trang login co reCAPTCHA). Anh vui long dang nhap lai ERP va cap nhat Secret ERP_COOKIE!'
      );
    }

    try {
      await page.locator('table.table tbody tr').first().waitFor({ state: 'visible', timeout: 35000 });
    } catch (err) {
      if (page.url().includes('/user/login')) {
        throw new Error(
          'PHIEN_ERP_HET_HAN: Phien dang nhap ERP da het han. Anh vui long dang nhap lai ERP va cap nhat Secret ERP_COOKIE!'
        );
      }
      await page.screenshot({ path: 'debug-erp-timeout.png', fullPage: true }).catch(() => {});
      throw err;
    }

    const meta = await page.evaluate(() => ({
      fromDate: document.querySelector('input#from_date')?.value || '',
      toDate: document.querySelector('input#to_date')?.value || '',
      totalCountText: document.querySelector('.pagination strong.count')?.innerText?.trim() || '',
      pageLinks: Array.from(document.querySelectorAll('a.paging-link'))
        .map((a) => a.getAttribute('href'))
        .filter((h) => h && h.includes('page=')),
    }));

    const uniquePageUrls = Array.from(
      new Set(
        meta.pageLinks.map((href) =>
          href.startsWith('http') ? href : new URL(href, 'https://center.erp-portal.vn').toString()
        )
      )
    );

    const allStores = [];
    console.log('[ERP] Quet trang 1...');
    allStores.push(...(await scrapeCurrentPageStores(page)));

    // Quet cac trang tiep theo (page=2, page=3, ...)
    for (const pageUrl of uniquePageUrls) {
      if (pageUrl.includes('page=1') && !pageUrl.includes('page=10')) continue;
      console.log(`[ERP] Quet trang tiep: ${pageUrl}`);
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.locator('table.table tbody tr').first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(1000);
      allStores.push(...(await scrapeCurrentPageStores(page)));
    }

    // Loai trung theo storeId hoac storeName
    const seen = new Set();
    const dedupedStores = [];
    for (const s of allStores) {
      const key = s.storeId || s.storeName;
      if (seen.has(key)) continue;
      seen.add(key);
      dedupedStores.push(s);
    }

    return {
      fetchedAt: new Date().toISOString(),
      fromDate: meta.fromDate,
      toDate: meta.toDate,
      totalStores: dedupedStores.length,
      stores: dedupedStores,
    };
  } finally {
    await browser.close();
  }
}
