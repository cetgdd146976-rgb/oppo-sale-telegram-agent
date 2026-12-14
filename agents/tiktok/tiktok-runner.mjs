import { GoogleGenAI } from '@google/genai';
import { escapeHtml, sendTelegramMessage } from '../../lib/telegram.mjs';
import { formatDateVN, getVietnamDate, getVietnamTimestamp } from '../../lib/date-vn.mjs';
import { saveDashboardJson, shouldSendTelegram } from '../../lib/dashboard-json.mjs';

const DEFAULT_TIKTOK_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1xuLARk1zF_yNM4tUIKV0rgfJh5D1DGH_1Ep-ns3uo3g/edit';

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
  return /#\s*oppo\s*dong\s*thap/i.test(folded) || folded.includes('#oppodongthap');
}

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

function resolveWeekWindow(config = {}) {
  const todayStr = getVietnamDate(0);
  const [y, m, d] = todayStr.split('-').map(Number);
  const todayUtc = new Date(Date.UTC(y, m - 1, d));
  const dow = todayUtc.getUTCDay();
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const monDate = new Date(todayUtc);
  monDate.setUTCDate(todayUtc.getUTCDate() + diffToMon);
  const sunDate = new Date(monDate);
  sunDate.setUTCDate(monDate.getUTCDate() + 6);

  // Tuan truoc (de doi chieu nhanh dau tuan moi)
  const prevMon = new Date(monDate);
  prevMon.setUTCDate(monDate.getUTCDate() - 7);
  const prevSun = new Date(monDate);
  prevSun.setUTCDate(monDate.getUTCDate() - 1);

  const fmtIso = (dt) =>
    `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
      dt.getUTCDate()
    ).padStart(2, '0')}`;

  const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(config.fromDate || '') ? config.fromDate : fmtIso(monDate);
  const toDate = /^\d{4}-\d{2}-\d{2}$/.test(config.toDate || '') ? config.toDate : fmtIso(sunDate);

  let weekNum = Math.ceil(d / 7);
  const manualWeekMatch = String(config.activeWeek || '').match(/([1-5])/);
  if (manualWeekMatch) weekNum = Number(manualWeekMatch[1]);

  return {
    yearMonth: `${y}-${String(m).padStart(2, '0')}`,
    weekNum,
    fromDate,
    toDate,
    prevFromDate: fmtIso(prevMon),
    prevToDate: fmtIso(prevSun),
    weekLabel: `Tuần ${weekNum} (${formatDateVN(fromDate)} → ${formatDateVN(toDate)})`,
    defaultTarget: Number(config.defaultTarget || 3) || 3,
  };
}

/**
 * Doc danh sach video cong khai qua Official TikTok Creator Embed (__FRONTITY_CONNECT_STATE__)
 * Sieu nhanh (<0.5s/kenh), khong can trinh duyet, khong dinh CAPTCHA tren GitHub Actions!
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchPublicCreatorVideos(rawUrl) {
  let username = extractUsername(rawUrl);

  // Neu la link rut gon vt.tiktok.com / vm.tiktok.com / tiktok.com/t/... -> follow redirect lay username
  if (!username && /tiktok\.com\//i.test(rawUrl)) {
    const targetUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    try {
      const r = await fetch(targetUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8',
        },
      });
      username = extractUsername(r.url);
      if (!username) {
        const body = await r.text();
        const mUrl = body.match(/tiktok\.com\/@([a-zA-Z0-9._-]+)/i);
        const mUid = body.match(/"uniqueId"\s*:\s*"([a-zA-Z0-9._-]+)"/);
        username = mUrl?.[1] || mUid?.[1] || null;
      }
    } catch {}
  }

  if (!username) {
    return { username: '', error: 'Không nhận diện được @username', videos: [] };
  }

  const embedUrl = `https://www.tiktok.com/embed/@${encodeURIComponent(username)}`;
  const uas = [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  ];

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(embedUrl, {
        headers: {
          'User-Agent': uas[attempt % uas.length],
          'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8',
          Referer: 'https://www.google.com/',
        },
      });
      if (res.status === 429) {
        const waitMs = 4500 * (attempt + 1);
        console.log(`[TikTok] @${username} gap 429, doi ${waitMs}ms thu lai (lan ${attempt + 1})...`);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        return { username, error: `HTTP ${res.status}`, videos: [] };
      }
      const html = await res.text();
      const stateMatch = html.match(/<script[^>]*id="__FRONTITY_CONNECT_STATE__"[^>]*>([\s\S]*?)<\/script>/i);

      const collected = new Map();
      let privateAccount = false;
      let nickname = '';

      if (stateMatch && stateMatch[1]) {
        const state = JSON.parse(stateMatch[1]);
        const visit = (node) => {
          if (!node || typeof node !== 'object') return;
          if (typeof node.privateAccount === 'boolean') privateAccount = node.privateAccount;
          if (typeof node.nickname === 'string' && !nickname) nickname = node.nickname;
          if (Array.isArray(node.videoList)) {
            for (const v of node.videoList) {
              if (!v?.id) continue;
              const id = String(v.id);
              collected.set(id, {
                videoId: id,
                caption: String(v.desc || ''),
                date: getVietnamDateFromVideo({ videoId: id, createTime: v.createTime }),
              });
            }
          }
          for (const child of Object.values(node)) {
            if (child && typeof child === 'object') visit(child);
          }
        };
        visit(state);
      }

      return {
        username,
        nickname,
        privateAccount,
        videos: Array.from(collected.values()),
      };
    } catch (err) {
      if (attempt === 3) return { username, error: err.message, videos: [] };
      await sleep(3000);
    }
  }
  return { username, error: 'HTTP 429', videos: [] };
}

function formatDatesGrouped(videos = []) {
  const byDay = {};
  for (const v of videos) {
    if (!v.date) continue;
    const [, mm, dd] = v.date.split('-');
    const lbl = `${dd}/${mm}`;
    byDay[lbl] = (byDay[lbl] || 0) + 1;
  }
  return Object.entries(byDay)
    .sort(([a], [b]) => {
      const [da, ma] = a.split('/');
      const [db, mb] = b.split('/');
      return `${ma}-${da}`.localeCompare(`${mb}-${db}`);
    })
    .map(([lbl, cnt]) => (cnt > 1 ? `${lbl} (${cnt})` : lbl))
    .join(', ');
}

async function generateTikTokAiSummary(report) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !report.results.length) return '';

  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  const prompt = `Bạn là Agent TikTok quản lý tiến độ đăng video #oppodongthap của đội ngũ nhân viên OPPO Đồng Tháp.
Kỳ đánh giá hiện tại: ${report.weekLabel}
Dữ liệu thực tế từng nhân viên (gồm số clip tuần này, tuần trước và cả tháng):
${JSON.stringify(
  report.results.map((r) => ({
    name: r.name,
    username: `@${r.username}`,
    target: r.target,
    weeklyCount: r.weeklyCount,
    weeklyDates: r.postedDatesText,
    missing: r.missingCount,
    lastWeekCount: r.prevWeekCount,
    monthMatchedCount: r.monthCount,
    monthDates: r.monthDatesText,
    status: r.statusText,
  })),
  null,
  2
)}

Hãy viết 4 gạch đầu dòng NHẬN XÉT NGẮN GỌN, THỰC TẾ (tiếng Việt, KHÔNG bịa số):
1. Tiến độ tuần hiện tại (${report.weekLabel}): tổng số clip #oppodongthap đã đăng và số bạn đã hoàn thành Target.
2. Ghi nhận các bạn hoạt động tích cực nhất (có nhiều video #oppodongthap trong tuần này / trong tháng).
3. Chỉ rõ những bạn chưa có video #oppodongthap nào (hoặc để kênh riêng tư / thiếu nhiều clip) cần nhắc nhở đăng bài ngay.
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
    `[Agent TikTok] Quet ${staffList.length} kenh · ${week.weekLabel} · Target mac dinh: ${week.defaultTarget}`
  );

  const results = [];
  for (let idx = 0; idx < staffList.length; idx++) {
    const person = staffList[idx];
    if (idx > 0) await sleep(2600); // Gian cach lich su 2.6s giua cac kenh tranh HTTP 429
    const targetForWeek =
      person.weekTargets?.[week.weekNum] !== null &&
      person.weekTargets?.[week.weekNum] !== undefined &&
      person.weekTargets?.[week.weekNum] !== '' &&
      !Number.isNaN(Number(person.weekTargets[week.weekNum]))
        ? Number(person.weekTargets[week.weekNum])
        : week.defaultTarget;

    const scraped = await fetchPublicCreatorVideos(person.tiktokUrl);
    const matchedVideos = (scraped.videos || []).filter((v) => hasOppoDongThapHashtag(v.caption));

    const weeklyVideos = matchedVideos.filter(
      (v) => v.date && v.date >= week.fromDate && v.date <= week.toDate
    );
    const prevWeekVideos = matchedVideos.filter(
      (v) => v.date && v.date >= week.prevFromDate && v.date <= week.prevToDate
    );
    const monthVideos = matchedVideos.filter((v) => v.date && v.date.startsWith(week.yearMonth));

    const weeklyDates = formatDatesGrouped(weeklyVideos);
    const monthDates = formatDatesGrouped(monthVideos);

    const weeklyCount = weeklyVideos.length;
    const missingCount = Math.max(0, targetForWeek - weeklyCount);

    let statusText = '🟡 Đang chạy';
    if (scraped.privateAccount) {
      statusText = '🔒 Kênh riêng tư';
    } else if (scraped.error) {
      statusText = `⚠️ ${scraped.error}`;
    } else if (weeklyCount >= targetForWeek) {
      statusText = '🟢 Đạt Target';
    } else if (weeklyCount === 0) {
      statusText = monthVideos.length > 0 ? `🟠 Tuần này 0 (Tháng: ${monthVideos.length})` : '🔴 Chưa đăng';
    }

    const postedSummary = weeklyDates
      ? `Tuần này: ${weeklyDates}`
      : monthDates
      ? `Tuần này chưa đăng (Trong tháng: ${monthDates})`
      : 'Chưa có clip #oppodongthap';

    console.log(
      `[TikTok] ${person.name} (@${scraped.username}): quet=${scraped.videos.length}, #oppodongthap thang=${monthVideos.length}, tuan=${weeklyCount}/${targetForWeek}`
    );

    results.push({
      rowNumber: person.rowNumber,
      sheetName: person.sheetName,
      name: person.name,
      shop: person.shop,
      tiktokUrl: person.tiktokUrl,
      username: scraped.username,
      nickname: scraped.nickname || '',
      target: targetForWeek,
      weeklyCount,
      prevWeekCount: prevWeekVideos.length,
      monthCount: monthVideos.length,
      missingCount,
      postedDatesText: postedSummary,
      weeklyDatesOnly: weeklyDates || 'Chưa đăng',
      monthDatesText: monthDates || '—',
      totalMatchedRecent: matchedVideos.length,
      totalScanned: (scraped.videos || []).length,
      statusText,
    });
  }

  const updatedAt = getVietnamTimestamp();
  const totalStaff = results.length;
  const achievedCount = results.filter((r) => r.weeklyCount >= r.target && r.target > 0).length;
  const zeroPostCount = results.filter((r) => r.weeklyCount === 0).length;
  const totalWeeklyVideos = results.reduce((s, r) => s + r.weeklyCount, 0);
  const totalMonthVideos = results.reduce((s, r) => s + r.monthCount, 0);
  const totalMissingVideos = results.reduce((s, r) => s + r.missingCount, 0);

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

  saveDashboardJson('tiktok.json', {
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
      totalMonthVideos,
      totalMissingVideos,
    },
    aiAnalysis,
    results,
  });
}

main().catch((err) => {
  console.error('[Agent TikTok] Loi:', err);
  process.exit(1);
});
