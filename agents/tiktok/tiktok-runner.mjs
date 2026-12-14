import { chromium } from 'playwright';
import { GoogleGenAI } from '@google/genai';
import { escapeHtml, sendTelegramMessage } from '../../lib/telegram.mjs';
import { formatDateVN, getVietnamDate, getVietnamTimestamp } from '../../lib/date-vn.mjs';
import { saveDashboardJson, shouldSendTelegram } from '../../lib/dashboard-json.mjs';

const DEFAULT_TIKTOK_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1xuLARk1zF_yNM4tUIKV0rgfJh5D1DGH_1Ep-ns3uo3g/edit';

/**
 * Bo dau tieng Viet & chuyen chu thuong de bat chinh xac ca 3 kieu hashtag:
 * #oppodongthap, #OPPODONGTHAP, #OppoĐồngTháp, #oppodongtháp...
 */
function foldVietnamese(str = '') {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function hasOppoDongThapHashtag(caption = '') {
  const folded = foldVietnamese(caption);
  // Bat #oppodongthap (co dau #) hoac chuoi hashtag dinh nhau
  return /#\s*oppo\s*dong\s*thap/i.test(folded) || folded.includes('#oppodongthap');
}

/**
 * Giai ma ngay tao video chinh xac theo gio Viet Nam (UTC+7) tu TikTok 64-bit Snowflake videoId
 * hoac createTime Unix seconds!
 */
function getVietnamDateFromVideo({ videoId, createTime }) {
  let unixSec = Number(createTime || 0);
  if (!unixSec && videoId && /^\d{15,22}$/.test(String(videoId))) {
    try {
      unixSec = Number(BigInt(String(videoId)) >> 32n);
    } catch {}
  }
  if (!unixSec || unixSec < 1500000000 || unixSec > 2100000000) return null;
  const vnDate = new Date((unixSec + 7 * 3600) * 1000);
  const yyyy = vnDate.getUTCFullYear();
  const mm = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(vnDate.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function extractUsername(rawUrl = '') {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  const atMatch = s.match(/tiktok\.com\/@([a-zA-Z0-9._-]+)/i);
  if (atMatch) return atMatch[1].replace(/\/+$/, '');
  if (s.startsWith('@')) return s.slice(1).split(/[/?#\s]/)[0];
  if (/^[a-zA-Z0-9._-]{2,40}$/.test(s) && !s.includes('/')) return s;
  return null;
}

/**
 * Tinh khung tuan hien tai (Thu 2 -> Chu Nhat) va so thu tu Tuan trong thang (1..5)
 */
function resolveWeekWindow(config = {}) {
  const todayStr = getVietnamDate(0);
  const [y, m, d] = todayStr.split('-').map(Number);
  const todayUtc = new Date(Date.UTC(y, m - 1, d));
  // getUTCDay(): 0 = CN, 1 = T2 .. 6 = T7
  const dow = todayUtc.getUTCDay();
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const monDate = new Date(todayUtc);
  monDate.setUTCDate(todayUtc.getUTCDate() + diffToMon);
  const sunDate = new Date(monDate);
  sunDate.setUTCDate(monDate.getUTCDate() + 6);

  const fmtIso = (dt) =>
    `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
      dt.getUTCDate()
    ).padStart(2, '0')}`;

  const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(config.fromDate || '') ? config.fromDate : fmtIso(monDate);
  const toDate = /^\d{4}-\d{2}-\d{2}$/.test(config.toDate || '') ? config.toDate : fmtIso(sunDate);

  // Xac dinh Tuan 1..5
  let weekNum = Math.ceil(d / 7);
  const manualWeekMatch = String(config.activeWeek || '').match(/([1-5])/);
  if (manualWeekMatch) weekNum = Number(manualWeekMatch[1]);

  return {
    weekNum,
    fromDate,
    toDate,
    weekLabel: `Tuần ${weekNum} (${formatDateVN(fromDate)} → ${formatDateVN(toDate)})`,
    defaultTarget: Number(config.defaultTarget || 3) || 3,
  };
}

async function fetchCaptionViaOembed(username, videoId) {
  try {
    const videoUrl = `https://www.tiktok.com/@${username}/video/${videoId}`;
    const res = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(videoUrl)}`);
    if (!res.ok) return '';
    const j = await res.json();
    return String(j.title || '');
  } catch {
    return '';
  }
}

/**
 * Quet danh sach video cong khai cua 1 kenh TikTok (KHONG BAO GIO giai/vuot CAPTCHA!)
 */
async function scrapeUserTikTokVideos(context, rawUrl) {
  let username = extractUsername(rawUrl);
  const page = await context.newPage();
  const collected = new Map(); // videoId -> { videoId, caption, createTime, date }

  try {
    // Lang nghe XHR /api/post/item_list cua TikTok neu trinh duyet tai duoc
    page.on('response', async (res) => {
      try {
        const u = res.url();
        if (u.includes('/api/post/item_list') || u.includes('/api/creator/item_list')) {
          const j = await res.json().catch(() => null);
          const list = j?.itemList || j?.items || [];
          for (const item of list) {
            if (!item?.id) continue;
            const date = getVietnamDateFromVideo({ videoId: item.id, createTime: item.createTime });
            collected.set(String(item.id), {
              videoId: String(item.id),
              caption: String(item.desc || ''),
              date,
            });
          }
        }
      } catch {}
    });

    const targetUrl = username
      ? `https://www.tiktok.com/@${username}`
      : rawUrl.startsWith('http')
      ? rawUrl
      : `https://www.tiktok.com/@${rawUrl}`;

    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3000);

    // Neu la link rut gon vt.tiktok.com, lay lai username sau khi redirect
    if (!username) {
      username = extractUsername(page.url());
    }

    // Kiem tra CAPTCHA — TUYET DOI KHONG GIAI HOAC BYPASS CAPTCHA!
    const hasCaptcha = await page
      .locator('#captcha-verify-image, .secsdk-captcha-wrapper, [id*="captcha" i]:visible')
      .first()
      .isVisible()
      .catch(() => false);

    if (hasCaptcha && collected.size === 0) {
      return {
        username,
        blockedByCaptcha: true,
        videos: [],
      };
    }

    // Quet them tu SSR JSON (__UNIVERSAL_DATA_FOR_REHYDRATION__) & DOM grid a[href*="/video/"]
    const domItems = await page.evaluate(() => {
      const out = [];
      try {
        const scriptEl = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
        if (scriptEl && scriptEl.textContent) {
          const parsed = JSON.parse(scriptEl.textContent);
          const scope = parsed?.__DEFAULT_SCOPE__ || {};
          for (const val of Object.values(scope)) {
            const items = val?.itemList || val?.userInfo?.itemList || [];
            if (Array.isArray(items)) {
              items.forEach((it) => {
                if (it?.id) out.push({ videoId: String(it.id), caption: String(it.desc || ''), createTime: it.createTime });
              });
            }
          }
        }
      } catch {}
      document.querySelectorAll('a[href*="/video/"]').forEach((a) => {
        const href = a.getAttribute('href') || '';
        const m = href.match(/\/video\/(\d{15,22})/);
        if (!m) return;
        const imgAlt = a.querySelector('img')?.getAttribute('alt') || '';
        const text = (a.innerText || '').trim();
        out.push({
          videoId: m[1],
          caption: imgAlt || text,
        });
      });
      return out;
    });

    for (const item of domItems) {
      if (!collected.has(item.videoId)) {
        collected.set(item.videoId, {
          videoId: item.videoId,
          caption: item.caption || '',
          date: getVietnamDateFromVideo({ videoId: item.videoId, createTime: item.createTime }),
        });
      }
    }

    // Voi cac video trong 35 ngay gan nhat ma caption bi trong, goi API oEmbed chinh chu TikTok de lay full caption + hashtag!
    const recentCutoff = getVietnamDate(-35);
    const videos = Array.from(collected.values());
    for (const v of videos.slice(0, 25)) {
      if ((!v.caption || !v.caption.includes('#')) && (!v.date || v.date >= recentCutoff) && username) {
        const oembedTitle = await fetchCaptionViaOembed(username, v.videoId);
        if (oembedTitle) v.caption = oembedTitle;
      }
    }

    return {
      username,
      blockedByCaptcha: false,
      videos,
    };
  } catch (err) {
    return {
      username,
      error: err.message,
      videos: [],
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function generateTikTokAiSummary(report) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !report.results.length) return '';

  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  const prompt = `Bạn là Agent TikTok quản lý tiến độ đăng video #oppodongthap của đội ngũ nhân viên OPPO Đồng Tháp.
Kỳ đánh giá: ${report.weekLabel}
Dữ liệu thực tế từng nhân viên:
${JSON.stringify(
  report.results.map((r) => ({
    name: r.name,
    shop: r.shop,
    target: r.target,
    weeklyCount: r.weeklyCount,
    postedDates: r.postedDatesText,
    missing: r.missingCount,
    status: r.statusText,
  })),
  null,
  2
)}

Hãy viết 3-4 gạch đầu dòng NHẬN XÉT NGẮN GỌN (tiếng Việt, KHÔNG bịa số):
1. Tổng quan tiến độ hoàn thành Target video #oppodongthap của cả team trong tuần này.
2. Khen các bạn đã đạt/vượt Target và đăng bài đều.
3. Nhắc danh sách các bạn chưa đăng bài hoặc còn thiếu nhiều video nhất cần đôn đốc ngay.
Chỉ dùng dấu gạch đầu dòng "• " và văn bản thuần.`;

  try {
    const res = await ai.models.generateContent({ model, contents: prompt });
    return (res.text || '').trim();
  } catch {
    return '';
  }
}

async function main() {
  const webhookUrl = (process.env.GOOGLE_SHEET_TIKTOK_WEBHOOK_URL || '').trim();
  const sheetUrl = process.env.GOOGLE_SHEET_TIKTOK_URL || DEFAULT_TIKTOK_SHEET_URL;

  if (!webhookUrl) {
    console.warn('[Agent TikTok] Chua cau hinh GOOGLE_SHEET_TIKTOK_WEBHOOK_URL!');
    saveDashboardJson('tiktok.json', {
      agent: 'Agent TikTok',
      configured: false,
      updatedAt: getVietnamTimestamp(),
      sheetUrl,
      message: 'Chưa gắn GOOGLE_SHEET_TIKTOK_WEBHOOK_URL cho file BÁO CÁO TIKTOK.',
      results: [],
    });
    return;
  }

  console.log('[Agent TikTok] Dang doc danh sach nhan vien & Target tuan tu Sheet BÁO CÁO TIKTOK...');
  const getRes = await fetch(webhookUrl, { method: 'GET', redirect: 'follow' });
  const sheetPayload = await getRes.json();
  if (!getRes.ok || !sheetPayload.ok) {
    throw new Error(`Khong doc duoc Google Sheet BÁO CÁO TIKTOK: ${JSON.stringify(sheetPayload).slice(0, 200)}`);
  }

  const week = resolveWeekWindow(sheetPayload.config);
  const staffList = sheetPayload.staff || [];
  console.log(
    `[Agent TikTok] Tim thay ${staffList.length} nhan vien · ${week.weekLabel} · Target mac dinh: ${week.defaultTarget}`
  );

  const browser = await chromium.launch({ headless: true });
  const results = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1366, height: 900 },
      locale: 'vi-VN',
      timezoneId: 'Asia/Ho_Chi_Minh',
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });

    for (const person of staffList) {
      const targetForWeek =
        person.weekTargets?.[week.weekNum] !== null &&
        person.weekTargets?.[week.weekNum] !== undefined &&
        !Number.isNaN(Number(person.weekTargets[week.weekNum]))
          ? Number(person.weekTargets[week.weekNum])
          : week.defaultTarget;

      console.log(`[Agent TikTok] Dang quet: ${person.name} (${person.tiktokUrl})...`);
      const scraped = await scrapeUserTikTokVideos(context, person.tiktokUrl);

      // Loc cac video co hashtag #oppodongthap / #OPPODONGTHAP / #OppoĐồngTháp
      const matchedVideos = (scraped.videos || []).filter((v) => hasOppoDongThapHashtag(v.caption));

      // Loc cac video nam trong khung Tuan hien tai [week.fromDate .. week.toDate]
      const weeklyVideos = matchedVideos.filter(
        (v) => v.date && v.date >= week.fromDate && v.date <= week.toDate
      );

      // Gom theo ngay dang (dd/MM)
      const byDay = {};
      for (const v of weeklyVideos) {
        const [, mm, dd] = v.date.split('-');
        const label = `${dd}/${mm}`;
        byDay[label] = (byDay[label] || 0) + 1;
      }
      const postedDatesText = Object.entries(byDay)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([dayLbl, cnt]) => (cnt > 1 ? `${dayLbl} (${cnt} clip)` : dayLbl))
        .join(', ');

      const weeklyCount = weeklyVideos.length;
      const missingCount = Math.max(0, targetForWeek - weeklyCount);

      let statusText = '🟡 Đang chạy';
      if (scraped.blockedByCaptcha) {
        statusText = '⚠️ TikTok giới hạn quét';
      } else if (scraped.error) {
        statusText = '⚠️ Lỗi link kênh';
      } else if (weeklyCount >= targetForWeek) {
        statusText = '🟢 Đạt Target';
      } else if (weeklyCount === 0) {
        statusText = '🔴 Chưa đăng';
      }

      results.push({
        rowNumber: person.rowNumber,
        sheetName: person.sheetName,
        name: person.name,
        shop: person.shop,
        tiktokUrl: person.tiktokUrl,
        username: scraped.username || extractUsername(person.tiktokUrl) || '',
        target: targetForWeek,
        weeklyCount,
        missingCount,
        postedDatesText: postedDatesText || 'Chưa đăng',
        totalMatchedRecent: matchedVideos.length,
        totalScanned: (scraped.videos || []).length,
        statusText,
      });
    }
  } finally {
    await browser.close();
  }

  const updatedAt = getVietnamTimestamp();
  const totalStaff = results.length;
  const achievedCount = results.filter((r) => r.statusText.includes('Đạt')).length;
  const zeroPostCount = results.filter((r) => r.weeklyCount === 0).length;
  const totalWeeklyVideos = results.reduce((s, r) => s + r.weeklyCount, 0);
  const totalMissingVideos = results.reduce((s, r) => s + r.missingCount, 0);

  // Ghi nguoc ket qua len Google Sheet "BÁO CÁO TIKTOK"
  await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      updatedAt,
      weekLabel: week.weekLabel,
      results,
    }),
    redirect: 'follow',
  }).catch((err) => console.error('[Agent TikTok] Loi ghi Sheet:', err.message));

  const aiAnalysis = await generateTikTokAiSummary({ weekLabel: week.weekLabel, results });

  const dashboardPayload = {
    agent: 'Agent TikTok',
    configured: true,
    updatedAt,
    updatedAtIso: new Date().toISOString(),
    weekNum: week.weekNum,
    fromDate: week.fromDate,
    toDate: week.toDate,
    weekLabel: week.weekLabel,
    defaultTarget: week.defaultTarget,
    sheetUrl,
    totals: {
      totalStaff,
      achievedCount,
      zeroPostCount,
      totalWeeklyVideos,
      totalMissingVideos,
    },
    aiAnalysis,
    results,
  };

  saveDashboardJson('tiktok.json', dashboardPayload);

  if (shouldSendTelegram()) {
    const lines = results
      .map(
        (r, i) =>
          `${i + 1}. ${r.statusText} <b>${escapeHtml(r.name)}</b>: <b>${r.weeklyCount}/${
            r.target
          } clip</b> · Ngày: ${escapeHtml(r.postedDatesText)}${
            r.missingCount > 0 ? ` · <b>Thiếu ${r.missingCount}</b>` : ''
          }`
      )
      .join('\n');
    await sendTelegramMessage(
      [
        `🎵 <b>[AGENT TIKTOK] TIẾN ĐỘ HASHTAG #OPPODONGTHAP</b>`,
        `📅 ${escapeHtml(week.weekLabel)}`,
        `📌 Đạt Target: <b>${achievedCount}/${totalStaff}</b> · Tổng đã đăng: <b>${totalWeeklyVideos} clip</b> · Còn thiếu: <b>${totalMissingVideos} clip</b>`,
        '',
        lines || '<i>(Chưa có danh sách nhân viên trong Sheet BÁO CÁO TIKTOK)</i>',
        '',
        `👉 <a href="${escapeHtml(sheetUrl)}">Mở Google Sheet: BÁO CÁO TIKTOK</a>`,
      ].join('\n')
    );
  }
}

main().catch((err) => {
  console.error('[Agent TikTok] Loi:', err);
  process.exit(1);
});
