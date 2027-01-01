import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { escapeHtml, sendTelegramMessage } from '../../lib/telegram.mjs';
import { formatDateVN, getVietnamDate, getVietnamTimestamp } from '../../lib/date-vn.mjs';
import { saveDashboardJson, shouldSendTelegram } from '../../lib/dashboard-json.mjs';

const DEFAULT_TIKTOK_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1xuLARk1zF_yNM4tUIKV0rgfJh5D1DGH_1Ep-ns3uo3g/edit';
const MONTHLY_VIDEO_TARGET = 20;
const TIKTOK_ARCHIVE_DIR = path.resolve(process.cwd(), 'data', 'tiktok');
const STAFF_LINKS_FILE = path.resolve(process.cwd(), 'agents', 'tiktok', 'staff-links.json');

function loadLocalStaffLinks() {
  try {
    if (fs.existsSync(STAFF_LINKS_FILE)) {
      const list = JSON.parse(fs.readFileSync(STAFF_LINKS_FILE, 'utf8'));
      if (Array.isArray(list) && list.length > 0) return list;
    }
  } catch {}
  return [];
}

function extractHashtags(caption = '') {
  const matches = String(caption || '').match(/#[\p{L}\p{N}_]+/gu) || [];
  const seen = new Set();
  const out = [];
  for (const tag of matches) {
    const folded = foldVietnamese(tag).replace(/\s+/g, '');
    if (seen.has(folded)) continue;
    seen.add(folded);
    out.push(tag);
  }
  return out;
}

function loadTikTokArchive(yearMonth) {
  try {
    const file = path.join(TIKTOK_ARCHIVE_DIR, `${yearMonth}.json`);
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return { yearMonth, channels: {} };
}

function saveTikTokArchive(yearMonth, archive) {
  fs.mkdirSync(TIKTOK_ARCHIVE_DIR, { recursive: true });
  const file = path.join(TIKTOK_ARCHIVE_DIR, `${yearMonth}.json`);
  fs.writeFileSync(file, JSON.stringify(archive, null, 2), 'utf8');
}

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
  // Nhan dien moi bien the khong phan biet hoa/thuong, co dau/khong dau, co/khong khoang trang:
  // #OPPODONGTHAP, #oppodongthap, #OPPOĐỒNGTHÁP, #Oppođồngtháp, #oppo đồng tháp, oppo đồng tháp...
  return /#?\s*oppo[\s._-]*dong[\s._-]*thap/i.test(folded);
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

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(embedUrl, {
        signal: AbortSignal.timeout(9000),
        headers: {
          'User-Agent': uas[attempt % uas.length],
          'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8',
          Referer: 'https://www.google.com/',
        },
      });
      if (res.status === 429) {
        const waitMs = 2200 * (attempt + 1);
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
      if (attempt === 2) return { username, error: err.message, videos: [] };
      await sleep(1500);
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
  const localStaff = loadLocalStaffLinks();

  let sheetPayload = { ok: false, config: {}, staff: [] };
  if (webhookUrl) {
    console.log('[Agent TikTok] Dang doc cau hinh Target tuan tu Sheet BÁO CÁO TIKTOK...');
    try {
      const getRes = await fetch(webhookUrl, { method: 'GET', redirect: 'follow' });
      const j = await getRes.json();
      if (getRes.ok && j.ok) sheetPayload = j;
    } catch (err) {
      console.warn('[Agent TikTok] Khong doc duoc Sheet, dung danh sach local:', err.message);
    }
  }

  // Uu tien file link tiktok moi nhat tu agents/tiktok/staff-links.json (dong bo tu link tiktok.xlsx)
  const staffList =
    localStaff.length > 0
      ? localStaff.map((p, idx) => ({
          rowNumber: p.stt || idx + 1,
          sheetName: 'link tiktok.xlsx',
          stt: p.stt || idx + 1,
          name: p.name,
          shop: p.shop || '',
          tiktokUrl: p.tiktokUrl,
          username: p.username || '',
          oldUsername: p.oldUsername || '',
          weekTargets: {},
        }))
      : sheetPayload.staff || [];

  if (staffList.length === 0) {
    saveDashboardJson('tiktok.json', {
      agent: 'Agent TikTok',
      configured: false,
      updatedAt: getVietnamTimestamp(),
      sheetUrl,
      message: 'Chưa có danh sách link TikTok nhân sự.',
      results: [],
    });
    return;
  }

  const todayIso = getVietnamDate(0);
  const week = resolveWeekWindow(sheetPayload.config);
  const monthTarget = MONTHLY_VIDEO_TARGET;
  const archive = loadTikTokArchive(week.yearMonth);
  console.log(
    `[Agent TikTok] Quet ${staffList.length} kenh (tu link tiktok.xlsx) · Hom nay ${todayIso} · Thang ${week.yearMonth} (Target ${monthTarget})`
  );

  // Quet song song theo cum 3 kenh (nhanh gap 4 lan, giam tu ~240s xuong ~20s)
  const scrapedList = new Array(staffList.length);
  for (let b = 0; b < staffList.length; b += 3) {
    if (b > 0) await sleep(900);
    const slice = staffList.slice(b, b + 3);
    const batchOut = await Promise.all(slice.map((p) => fetchPublicCreatorVideos(p.tiktokUrl)));
    batchOut.forEach((item, j) => { scrapedList[b + j] = item; });
  }

  const hashtagFreq = {};
  const results = [];
  for (let idx = 0; idx < staffList.length; idx++) {
    const person = staffList[idx];
    const targetForWeek =
      person.weekTargets?.[week.weekNum] !== null &&
      person.weekTargets?.[week.weekNum] !== undefined &&
      person.weekTargets?.[week.weekNum] !== '' &&
      !Number.isNaN(Number(person.weekTargets[week.weekNum]))
        ? Number(person.weekTargets[week.weekNum])
        : week.defaultTarget;

    const scraped = scrapedList[idx];
    const uname = scraped.username || person.username || '';
    const chanKey = (uname || person.name || '').toLowerCase();

    // Gop video moi quet vao kho luu thang (khong bao gio mat video cu khi vuot 10 clip hoac gap 429)
    // Neu nhan su vua doi username (oldUsername) thi gop luon lich su cu trong thang
    const prevMap = {
      ...(person.oldUsername ? archive.channels[String(person.oldUsername).toLowerCase()] || {} : {}),
      ...(archive.channels[chanKey] || {}),
    };
    const mergedMap = { ...prevMap };
    for (const v of scraped.videos || []) {
      const vid = String(v.videoId || v.id || '');
      if (!vid) continue;
      mergedMap[vid] = {
        id: vid,
        date: v.date || prevMap[vid]?.date || '',
        caption: v.caption || prevMap[vid]?.caption || '',
        url: uname ? `https://www.tiktok.com/@${uname}/video/${vid}` : '',
      };
    }
    archive.channels[chanKey] = mergedMap;
    const allKnownVideos = Object.values(mergedMap).sort((a, b) =>
      String(a.date || '').localeCompare(String(b.date || '')) || String(a.id).localeCompare(String(b.id))
    );

    const enrichedAllVideos = allKnownVideos.map((v) => {
      const tags = extractHashtags(v.caption);
      for (const tg of tags) {
        const k = foldVietnamese(tg).replace(/\s+/g, '');
        if (!hashtagFreq[k]) hashtagFreq[k] = { tag: tg, key: k, count: 0 };
        hashtagFreq[k].count++;
      }
      return {
        id: v.id,
        date: v.date,
        dateVN: v.date ? `${v.date.slice(8, 10)}/${v.date.slice(5, 7)}` : '',
        caption: v.caption || '',
        hashtags: tags,
        url: v.url || (uname ? `https://www.tiktok.com/@${uname}/video/${v.id}` : ''),
      };
    });

    const matchedVideos = enrichedAllVideos.filter((v) => hasOppoDongThapHashtag(v.caption));
    const todayVideos = matchedVideos.filter((v) => v.date === todayIso);
    const weeklyVideos = matchedVideos.filter(
      (v) => v.date && v.date >= week.fromDate && v.date <= week.toDate
    );
    const prevWeekVideos = matchedVideos.filter(
      (v) => v.date && v.date >= week.prevFromDate && v.date <= week.prevToDate
    );
    const monthVideos = matchedVideos.filter((v) => v.date && v.date.startsWith(week.yearMonth));

    const weeklyDates = formatDatesGrouped(weeklyVideos);
    const monthDates = formatDatesGrouped(monthVideos);

    const todayCount = todayVideos.length;
    const weeklyCount = weeklyVideos.length;
    const missingCount = Math.max(0, targetForWeek - weeklyCount);
    const monthCount = monthVideos.length;
    const monthMissing = Math.max(0, monthTarget - monthCount);
    const monthVideoList = monthVideos.slice(0, monthTarget).map((v) => ({
      id: v.id,
      date: v.date,
      dateVN: v.dateVN,
      url: v.url,
    }));
    const monthVideoLinks = Array.from({ length: monthTarget }, (_, i) => monthVideoList[i]?.url || '');

    let statusText = '🟡 Đang chạy';
    if (scraped.privateAccount) {
      statusText = '🔒 Kênh riêng tư';
    } else if (scraped.error && matchedVideos.length === 0) {
      statusText = `⚠️ ${scraped.error}`;
    } else if (monthCount >= monthTarget) {
      statusText = '🟢 Đạt Target Tháng (20)';
    } else if (todayCount > 0) {
      statusText = `🟢 Hôm nay +${todayCount}`;
    } else if (weeklyCount >= targetForWeek) {
      statusText = '🟢 Đạt Tuần';
    } else if (monthCount === 0) {
      statusText = '🔴 Chưa đăng tháng này';
    } else {
      statusText = `🟠 Tháng: ${monthCount}/${monthTarget}`;
    }

    const postedSummary = monthDates
      ? `Tháng ${week.yearMonth.slice(5)}: ${monthDates}`
      : 'Chưa có clip #oppodongthap tháng này';

    console.log(
      `[TikTok] ${person.name} (@${uname}): luu=${allKnownVideos.length}, homnay=${todayCount}, #oppodongthap thang=${monthCount}/${monthTarget}, tong=${matchedVideos.length}`
    );

    results.push({
      rowNumber: person.rowNumber,
      sheetName: person.sheetName,
      name: person.name,
      shop: person.shop,
      tiktokUrl: person.tiktokUrl,
      username: uname,
      nickname: scraped.nickname || '',
      target: targetForWeek,
      todayCount,
      weeklyCount,
      prevWeekCount: prevWeekVideos.length,
      monthTarget,
      monthCount,
      monthMissing,
      monthVideos: monthVideoList,
      monthVideoLinks,
      allVideos: enrichedAllVideos,
      missingCount,
      postedDatesText: postedSummary,
      weeklyDatesOnly: weeklyDates || 'Chưa đăng',
      monthDatesText: monthDates || 'Chưa đăng',
      totalMatchedRecent: matchedVideos.length,
      totalScanned: allKnownVideos.length,
      statusText,
    });
  }

  saveTikTokArchive(week.yearMonth, archive);

  const popularHashtags = Object.values(hashtagFreq)
    .sort((a, b) => b.count - a.count)
    .slice(0, 24);

  const updatedAt = getVietnamTimestamp();
  const totalStaff = results.length;
  const achievedCount = results.filter((r) => r.weeklyCount >= r.target && r.target > 0).length;
  const achievedMonthCount = results.filter((r) => r.monthCount >= monthTarget).length;
  const zeroPostCount = results.filter((r) => r.monthCount === 0).length;
  const totalTodayVideos = results.reduce((s, r) => s + r.todayCount, 0);
  const totalWeeklyVideos = results.reduce((s, r) => s + r.weeklyCount, 0);
  const totalMonthVideos = results.reduce((s, r) => s + r.monthCount, 0);
  const totalAllVideos = results.reduce((s, r) => s + r.totalMatchedRecent, 0);
  const totalMissingVideos = results.reduce((s, r) => s + r.missingCount, 0);
  const totalMonthMissingVideos = results.reduce((s, r) => s + r.monthMissing, 0);

  if (webhookUrl) {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt,
        todayIso,
        yearMonth: week.yearMonth,
        monthTarget,
        weekLabel: week.weekLabel,
        results: results.map(({ allVideos, ...rest }) => rest),
        totals: {
          totalStaff,
          totalTodayVideos,
          totalMonthVideos,
          totalAllVideos,
          totalMonthMissingVideos,
        },
      }),
      redirect: 'follow',
    }).catch((err) => console.error('[Agent TikTok] Loi ghi Sheet:', err.message));
  }

  const aiAnalysis = await generateTikTokAiSummary({ weekLabel: week.weekLabel, results });

  saveDashboardJson('tiktok.json', {
    agent: 'Agent TikTok',
    sourceFile: 'Agent truyền thông/danh sách link tiktok/link tiktok.xlsx',
    configured: true,
    updatedAt,
    updatedAtIso: new Date().toISOString(),
    todayIso,
    todayVN: formatDateVN(todayIso),
    yearMonth: week.yearMonth,
    monthTarget,
    weekNum: week.weekNum,
    fromDate: week.fromDate,
    toDate: week.toDate,
    weekLabel: week.weekLabel,
    defaultTarget: week.defaultTarget,
    defaultHashtag: '#oppodongthap, #VNOPPOA7PRO, #OPPOWatch5',
    popularHashtags,
    sheetUrl,
    totals: {
      totalStaff,
      achievedCount,
      achievedMonthCount,
      zeroPostCount,
      totalTodayVideos,
      totalWeeklyVideos,
      totalMonthVideos,
      totalAllVideos,
      totalMissingVideos,
      totalMonthMissingVideos,
    },
    aiAnalysis,
    results,
  });
}

main().catch((err) => {
  console.error('[Agent TikTok] Loi:', err);
  process.exit(1);
});
