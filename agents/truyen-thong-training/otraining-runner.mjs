import { GoogleGenAI } from '@google/genai';
import { getVietnamTimestamp } from '../../lib/date-vn.mjs';
import { saveDashboardJson, shouldSendTelegram } from '../../lib/dashboard-json.mjs';
import { escapeHtml, sendTelegramMessage } from '../../lib/telegram.mjs';

const BASE_URL = 'https://www.otraining.io.vn';

async function fetchJson(url, authHeaders = {}) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: 'application/json',
    ...authHeaders,
  };
  const res = await fetch(url, { headers });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { ok: res.ok, status: res.status, json, text };
}

async function loginOTraining(username, password) {
  if (!username || !password) {
    return { ok: false, error: 'Chưa cấu hình OTRAINING_USERNAME / OTRAINING_PASSWORD trên GitHub Secrets.' };
  }
  const res = await fetch(`${BASE_URL}/api/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
    },
    body: JSON.stringify({ username: String(username).trim(), password: String(password).trim() }),
  });

  const rawCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : res.headers.get('set-cookie')
      ? [res.headers.get('set-cookie')]
      : [];
  const cookieHeader = rawCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  const data = await res.json().catch(() => ({}));

  if (!res.ok || !data.success) {
    return { ok: false, error: data.message || `Đăng nhập thất bại (HTTP ${res.status})` };
  }
  return { ok: true, user: data.user || {}, cookie: cookieHeader };
}

function normalizeCampaignList(mediaResp) {
  const a2o = (mediaResp?.a2o_campaigns || []).map((c) => ({ ...c, campaignType: 'a2o', typeLabel: 'A2O' }));
  const fm = (mediaResp?.fm_campaigns || []).map((c) => ({ ...c, campaignType: 'fm', typeLabel: 'Find Master' }));
  const noibo = (mediaResp?.noibo_campaigns || mediaResp?.internal_campaigns || []).map((c) => ({
    ...c,
    campaignType: 'noibo',
    typeLabel: 'Nội bộ (chung)',
  }));
  return { a2o, fm, noibo, all: [...a2o, ...fm, ...noibo] };
}

function getCurrentVietnamMonth() {
  const iso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
  return Number(iso.split('-')[1]); // 1..12
}

function pickDefaultMediaByMonth(listForType = [], allList = []) {
  const pool = listForType.length ? listForType : allList;
  if (!pool.length) return null;
  const curMonth = getCurrentVietnamMonth();
  const monthRegex = new RegExp(`\\b(?:t|th[áa]ng)\\s*0?${curMonth}\\b`, 'i');
  const nowMs = Date.now();

  // 1. Uu tien chien dich co chuong trinh dang dien ra trong thang/hom nay
  const activeNow = pool.filter((c) =>
    (c.programs || []).some((p) => {
      if (p.is_active === 1 || p.is_active === true) {
        const s = p.start_date ? Date.parse(p.start_date) : 0;
        const e = p.end_date ? Date.parse(p.end_date) : Infinity;
        return (!s || nowMs >= s) && (!e || nowMs <= e);
      }
      return false;
    })
  );
  if (activeNow.length) return activeNow[activeNow.length - 1];

  // 2. Uu tien chien dich ghi ro ten thang hien tai (T12, Thang 12...)
  const byMonthName = pool.filter((c) => monthRegex.test(String(c.name || '')));
  if (byMonthName.length) return byMonthName[byMonthName.length - 1];

  // 3. Fallback: chien dich moi nhat (ID lon nhat)
  return [...pool].sort((a, b) => Number(b.id || 0) - Number(a.id || 0))[0];
}

function pickDefaultTrainingByMonth(trainingCatalog = []) {
  if (!trainingCatalog.length) return null;
  const curMonth = getCurrentVietnamMonth();
  const monthRegex = new RegExp(`(?:^|\\s)t\\s*0?${curMonth}(?:\\.|\\s|$)|th[áa]ng\\s*0?${curMonth}\\b`, 'i');
  const inMonth = trainingCatalog.filter((c) => monthRegex.test(String(c.name || '')));
  const pool = inMonth.length ? inMonth : trainingCatalog;

  // Trong thang hien tai: uu tien chien dich co bai Noi bo -> co bai Doi tac -> ID moi nhat
  return (
    pool.find((c) => (c.internal_lessons?.length || 0) > 0) ||
    pool.find((c) => (c.partner_lessons?.length || 0) > 0) ||
    pool[0]
  );
}

async function fetchMediaSection({ campaignType, campaignId, programId = 'all', vung, area, mediaCatalog }) {
  const listForType = mediaCatalog[campaignType] || mediaCatalog.noibo || mediaCatalog.a2o || [];
  let selected =
    (campaignId ? listForType.find((c) => String(c.id) === String(campaignId)) : null) ||
    pickDefaultMediaByMonth(listForType, mediaCatalog.all);

  if (!selected) {
    return { error: 'Không tìm thấy chiến dịch Truyền thông nào.', employees: [], problemLinks: [] };
  }

  const qs = new URLSearchParams({
    campaignType: selected.campaignType,
    campaignId: String(selected.id),
    programId: String(programId || 'all'),
  });
  if (vung) qs.set('vung', vung);
  if (area) qs.set('area', area);

  const [sumRes, probRes] = await Promise.all([
    fetchJson(`${BASE_URL}/api/media-dashboard/summary?${qs.toString()}`),
    fetchJson(`${BASE_URL}/api/media-dashboard/problem-links?${qs.toString()}&page=1&limit=100`),
  ]);

  // Fetch tat ca trang nhan vien (limit=100)
  const allEmployees = [];
  let page = 1;
  let totalPages = 1;
  while (page <= totalPages && page <= 10) {
    const empRes = await fetchJson(
      `${BASE_URL}/api/media-dashboard/employees?${qs.toString()}&search=&page=${page}&limit=100`
    );
    if (!empRes.ok || !empRes.json?.employees) break;
    allEmployees.push(...empRes.json.employees);
    totalPages = Number(empRes.json.totalPages || 1);
    page++;
  }

  const activePrograms = (selected.programs || []).map((p) => ({
    id: p.id,
    name: p.name,
    platform: p.platform || '',
    target: Number(p.target_count || p.target || 1),
  }));

  const employees = allEmployees.map((e) => {
    const progMap = new Map((e.programs || []).map((p) => [String(p.program_id), p]));
    const programDetails = activePrograms.map((ap) => {
      const p = progMap.get(String(ap.id));
      const approved = Number(p?.approved || 0);
      const submitted = Number(p?.submitted || 0);
      const target = Number(p?.target || ap.target || 1);
      const missing = Math.max(0, target - approved);
      return {
        programId: ap.id,
        programName: ap.name,
        submitted,
        approved,
        target,
        missing,
      };
    });

    const totalTarget = programDetails.reduce((s, p) => s + p.target, 0);
    const totalApproved = programDetails.reduce((s, p) => s + p.approved, 0);
    const totalSubmitted = programDetails.reduce((s, p) => s + p.submitted, 0);
    const totalMissing = programDetails.reduce((s, p) => s + p.missing, 0);
    const completedPrograms = programDetails.filter((p) => p.missing === 0 && p.target > 0).length;

    let statusText = '🟡 Đang làm';
    if (totalTarget > 0 && totalMissing === 0) statusText = '🟢 Hoàn thành';
    else if (totalApproved === 0 && totalSubmitted === 0) statusText = '🔴 Chưa làm';
    else if (totalMissing > 0) statusText = `🟡 Thiếu ${totalMissing}`;

    return {
      userId: e.user_id,
      employeeCode: e.employee_code || '',
      fullName: e.full_name || '',
      area: e.area || '',
      vung: e.vung || '',
      fbApproved: Number(e.facebook_count || 0),
      fbRejected: Number(e.facebook_rejected_count || 0),
      ttApproved: Number(e.tiktok_count || 0),
      ttRejected: Number(e.tiktok_rejected_count || 0),
      totalSubmitted,
      totalApproved,
      totalTarget,
      totalMissing,
      completedPrograms,
      totalPrograms: programDetails.length,
      programs: programDetails,
      statusText,
    };
  });

  employees.sort((a, b) => b.totalApproved - a.totalApproved || a.totalMissing - b.totalMissing);

  const problemLinks = (probRes.json?.links || probRes.json?.data || probRes.json?.problem_links || []).slice(0, 80).map((l) => ({
    userId: l.user_id || '',
    fullName: l.full_name || l.employee_name || '',
    employeeCode: l.employee_code || '',
    area: l.area || '',
    programName: l.program_name || '',
    url: l.link_url || l.url || l.link || '',
    status: l.state || l.status || l.tracking_status || 'Bị trừ',
    reason: l.reason || l.reject_reason || l.error_message || '',
  }));

  const doneCount = employees.filter((e) => e.totalTarget > 0 && e.totalMissing === 0).length;
  const zeroCount = employees.filter((e) => e.totalApproved === 0 && e.totalSubmitted === 0).length;
  const totalMissingAll = employees.reduce((s, e) => s + e.totalMissing, 0);

  return {
    campaignType: selected.campaignType,
    campaignTypeLabel: selected.typeLabel,
    campaignId: selected.id,
    campaignName: selected.name,
    vung: vung || 'Tất cả Vùng',
    area: area || 'Tất cả Khu vực',
    programs: activePrograms,
    summary: sumRes.json?.summary || {},
    totals: {
      totalStaff: employees.length,
      doneCount,
      inProgressCount: employees.length - doneCount - zeroCount,
      zeroCount,
      totalApprovedAll: employees.reduce((s, e) => s + e.totalApproved, 0),
      totalTargetAll: employees.reduce((s, e) => s + e.totalTarget, 0),
      totalMissingAll,
      problemLinkCount: problemLinks.length,
    },
    employees,
    problemLinks,
  };
}

async function fetchTrainingSection({ trainingCampaignId, trainingCatalog, auth, area, saleFilter }) {
  if (!auth.ok) {
    return {
      authenticated: false,
      error: auth.error,
      campaignId: trainingCampaignId || null,
      internalStaff: [],
      partnerOnline: [],
    };
  }

  const user = auth.user || {};
  const userArea = area || user.area || 'DONG THAP';
  const userType = user.type || user.user_type || user.role || 'Sale';
  const userId = user.id || user.userId || 7307;
  const authHeaders = {
    'x-user-info': encodeURIComponent(JSON.stringify(user)),
  };
  if (auth.cookie) authHeaders.Cookie = auth.cookie;

  let selected =
    (trainingCampaignId ? trainingCatalog.find((c) => String(c.id) === String(trainingCampaignId)) : null) ||
    pickDefaultTrainingByMonth(trainingCatalog);

  if (!selected) {
    return { authenticated: true, error: 'Không tìm thấy chiến dịch Training.', internalStaff: [], partnerOnline: [] };
  }

  const cId = selected.id;
  const commonQs = new URLSearchParams({
    campaignId: String(cId),
    activeStatus: 'all',
    typeFilter: 'all',
    userArea,
    userType,
    userId: String(userId),
  });
  if (saleFilter) commonQs.set('sale', saleFilter);

  // 1. Lay danh sach Check Shop / Coaching / Luyen tu van AI (Noi bo)
  const coachingAll = [];
  let cPage = 1;
  let cTotalPages = 1;
  while (cPage <= cTotalPages && cPage <= 10) {
    const r = await fetchJson(
      `${BASE_URL}/api/internal/coaching/list?${commonQs.toString()}&page=${cPage}&limit=100&statusFilter=all&aiPassFilter=all`,
      authHeaders
    );
    const rows = r.json?.data || r.json?.employees || r.json?.list || [];
    if (!r.ok || !Array.isArray(rows) || rows.length === 0) break;
    coachingAll.push(...rows);
    cTotalPages = Number(r.json?.totalPages || r.json?.pagination?.totalPages || 1);
    cPage++;
  }

  // 2. Lay danh sach Test Online Noi bo (bai hoc dau tien cua chien dich)
  const firstInternalLesson = (selected.internal_lessons || [])[0];
  const onlinePassMap = new Map();
  let internalOnlineSummary = null;
  if (firstInternalLesson) {
    const onQs = new URLSearchParams(commonQs);
    onQs.set('lessonId', String(firstInternalLesson.id));
    const [oSum, oDet] = await Promise.all([
      fetchJson(`${BASE_URL}/api/internal/training-online/summary?${onQs.toString()}`, authHeaders),
      fetchJson(`${BASE_URL}/api/internal/training-online/details?${onQs.toString()}&page=1&limit=200`, authHeaders),
    ]);
    internalOnlineSummary = oSum.json || null;
    const oRows = oDet.json?.data || oDet.json?.details || oDet.json?.results || [];
    for (const row of oRows) {
      const key = String(row.full_name || row.name || row.ho_ten || '').trim().toUpperCase();
      if (key) {
        const rawScore = row.diem_tb ?? row.avg_score ?? row.score ?? '';
        const scoreNum = rawScore !== '' && !Number.isNaN(Number(rawScore)) ? Math.round(Number(rawScore) * 10) / 10 : '';
        onlinePassMap.set(key, {
          attempts: Number(row.lan_lam || row.attempts || row.total_attempts || 0),
          avgScore: scoreNum,
          passed: Number(row.lan_max || 0) > 0 || Boolean(row.passed || row.is_pass || String(row.pass || '').toLowerCase() === 'pass'),
        });
      }
    }
  }

  // 3. Lay tong quat Noi bo + Doi tac Online
  const [tongQuatRes, partnerTongQuatRes] = await Promise.all([
    fetchJson(`${BASE_URL}/api/internal/tongquat-summary?${commonQs.toString()}`, authHeaders),
    fetchJson(`${BASE_URL}/api/doitac/tongquat-summary?campaignId=${cId}&userArea=${encodeURIComponent(userArea)}&userType=${encodeURIComponent(userType)}`, authHeaders),
  ]);

  let partnerOnlineSummary = null;
  const partnerOnline = [];
  const firstPartnerLesson = (selected.partner_lessons || [])[0];
  if (firstPartnerLesson) {
    const pQs = new URLSearchParams({
      campaignId: String(cId),
      lessonId: String(firstPartnerLesson.id),
      userArea,
      userType,
    });
    const [pSum, pDet] = await Promise.all([
      fetchJson(`${BASE_URL}/api/partner/training-online/summary?${pQs.toString()}`, authHeaders),
      fetchJson(`${BASE_URL}/api/partner/training-online/details?${pQs.toString()}&page=1&limit=200`, authHeaders),
    ]);
    partnerOnlineSummary = pSum.json || null;
    const pRows = pDet.json?.data || pDet.json?.details || pDet.json?.results || [];
    for (const row of pRows) {
      partnerOnline.push({
        fullName: row.full_name || row.ho_ten || row.name || '',
        shop: row.shop_name || row.store_name || row.shop || '',
        sale: row.sale_name || row.sale || '',
        score: row.max_score ?? row.score ?? row.diem_tb ?? '',
        attempts: Number(row.attempts || row.lan_lam || 1),
        passed: Number(row.max_score ?? row.score ?? 0) >= 100 || Boolean(row.passed || row.is_pass),
      });
    }
  }

  // Gop tien do Tung Nhan Vien (Noi bo)
  const internalStaff = coachingAll.map((r) => {
    const fullName = r.full_name || r.ho_ten || r.name || '';
    const online = onlinePassMap.get(fullName.trim().toUpperCase()) || null;
    const aiPassed = Number(r.ai_passed_count ?? r.ai_pass_count ?? r.luyen_tv_pass ?? 0);
    const aiTotal = Number(r.ai_total_count ?? r.luyen_tv_total ?? 3) || 3;
    const checkStatusRaw = String(r.status || r.check_status || r.trang_thai || 'Chưa check').trim();
    const checkResult = String(r.result || r.ket_qua || '').trim();
    const offlineDone = Boolean(r.offline_attended || r.training_offline || r.da_hoc_offline);
    const checkDone = /done|pass|hoàn thành/i.test(checkStatusRaw) || /pass/i.test(checkResult);
    const onlineDone = Boolean(online?.passed || r.online_passed);
    const aiDone = aiPassed >= aiTotal;

    const completedItems = [];
    const missingItems = [];
    if (firstInternalLesson) {
      if (onlineDone) completedItems.push('Test Online');
      else missingItems.push('Test Online');
    }
    if (offlineDone) completedItems.push('Offline');
    if (aiDone) completedItems.push(`Luyện TV AI (${aiPassed}/${aiTotal})`);
    else missingItems.push(`Luyện TV AI (${aiPassed}/${aiTotal})`);
    if (checkDone) completedItems.push('Check Shop');
    else missingItems.push('Check Shop');

    return {
      userId: r.user_id || r.id || '',
      employeeCode: r.employee_code || r.ma_nv || '',
      fullName,
      shop: r.shop_name || r.store_name || '',
      sale: r.sale_name || r.sale || '',
      offlineDone,
      onlineDone,
      onlineScore: online?.avgScore ?? '',
      aiPassed,
      aiTotal,
      checkStatus: checkStatusRaw,
      checkResult: checkResult || '-',
      checker: r.checker_name || r.nguoi_check || '',
      completedItems,
      missingItems,
      isAllDone: missingItems.length === 0,
    };
  });

  internalStaff.sort((a, b) => Number(b.isAllDone) - Number(a.isAllDone) || a.missingItems.length - b.missingItems.length);

  return {
    authenticated: true,
    loggedInUser: user.full_name || user.username || '',
    campaignId: cId,
    campaignName: selected.name,
    userArea,
    saleFilter: saleFilter || '',
    internalLessonName: firstInternalLesson?.name || '',
    partnerLessonName: firstPartnerLesson?.name || '',
    tongQuat: tongQuatRes.json || null,
    partnerTongQuat: partnerTongQuatRes.json || null,
    internalOnlineSummary,
    partnerOnlineSummary,
    totals: {
      totalStaff: internalStaff.length,
      allDoneCount: internalStaff.filter((s) => s.isAllDone).length,
      onlineDoneCount: internalStaff.filter((s) => s.onlineDone).length,
      aiDoneCount: internalStaff.filter((s) => s.aiPassed >= s.aiTotal).length,
      checkDoneCount: internalStaff.filter((s) => /done|pass/i.test(s.checkStatus) || /pass/i.test(s.checkResult)).length,
      partnerOnlineCount: partnerOnline.length,
    },
    internalStaff,
    partnerOnline,
  };
}

async function generateAiInsight(media, training) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return '';
  try {
    const ai = new GoogleGenAI({ apiKey });
    const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const prompt = `Bạn là Agent Quản lý Truyền thông & Training OPPO Đồng Tháp.
Tóm tắt ngắn gọn 3-4 gạch đầu dòng (tiếng Việt, KHÔNG bịa số):
1. Truyền thông (${media.campaignName} - ${media.area}): ${media.totals?.doneCount || 0}/${media.totals?.totalStaff || 0} NV hoàn thành, ${media.totals?.zeroCount || 0} NV chưa làm, còn thiếu ${media.totals?.totalMissingAll || 0} bài, ${media.totals?.problemLinkCount || 0} link lỗi.
2. Training (${training.campaignName || 'Chưa đăng nhập'}): ${training.authenticated ? `${training.totals?.allDoneCount || 0}/${training.totals?.totalStaff || 0} NV hoàn thành hết, Check Shop Done: ${training.totals?.checkDoneCount || 0}, Luyện AI đạt: ${training.totals?.aiDoneCount || 0}` : training.error}.
3. Gợi ý hành động ưu tiên nhắc team ngay hôm nay.
Chỉ dùng dấu gạch đầu dòng "• " và văn bản thuần.`;
    const res = await ai.models.generateContent({ model, contents: prompt });
    return (res.text || '').trim();
  } catch {
    return '';
  }
}

async function main() {
  const rawMediaType = (process.env.MEDIA_CAMPAIGN_TYPE || 'noibo').trim().toLowerCase();
  const mediaCampaignType = rawMediaType === 'internal' ? 'noibo' : rawMediaType;
  const mediaCampaignId = (process.env.MEDIA_CAMPAIGN_ID || '').trim();
  const vung = (process.env.MEDIA_VUNG || 'MIEN NAM').trim();
  const area = (process.env.MEDIA_AREA || 'DONG THAP').trim();
  const trainingCampaignId = (process.env.TRAINING_CAMPAIGN_ID || '').trim();
  const trainingSale = (process.env.TRAINING_SALE || '').trim();

  console.log('[Agent 6] Dang tai danh muc chien dich & dia ly tu otraining.io.vn...');
  const [mediaCampRes, locRes, trainCampRes] = await Promise.all([
    fetchJson(`${BASE_URL}/api/media-dashboard/campaigns`),
    fetchJson(`${BASE_URL}/api/staff/fm/locations`),
    fetchJson(`${BASE_URL}/api/campaigns-with-lessons-combined`),
  ]);

  const mediaCatalog = normalizeCampaignList(mediaCampRes.json || {});
  const trainingCatalog = Array.isArray(trainCampRes.json) ? trainCampRes.json : [];
  const locations = locRes.json || {};

  // 1. Dang nhap & Quet Chien dich Training (quanly.html?view=campaign -> noibo & doitac)
  const username = process.env.OTRAINING_USERNAME || process.env.DASHBOARD_USERNAME || '';
  const password = process.env.OTRAINING_PASSWORD || process.env.DASHBOARD_PASSWORD || '';
  console.log('[Agent 6] Dang nhap otraining.io.vn de lay danh sach team & Chien dich Training...');
  const auth = await loginOTraining(username, password);
  if (!auth.ok) console.warn('[Agent 6] Canh bao dang nhap Training:', auth.error);

  const training = await fetchTrainingSection({
    trainingCampaignId,
    trainingCatalog,
    auth,
    area,
    saleFilter: trainingSale,
  });

  // Lay danh sach dung team cua Sale dang nhap (NGUYEN VIET THAI) tu Training + /api/manager/employees
  const myTeamIds = new Set();
  const myTeamNames = new Set();
  const normName = (s) => String(s || '').trim().toUpperCase().replace(/\s+/g, ' ');
  for (const s of training.internalStaff || []) {
    if (s.userId) myTeamIds.add(String(s.userId));
    if (s.fullName) myTeamNames.add(normName(s.fullName));
  }
  if (auth.ok && auth.user) {
    const u = auth.user;
    const authHeaders = { 'x-user-info': encodeURIComponent(JSON.stringify(u)) };
    if (auth.cookie) authHeaders.Cookie = auth.cookie;
    const mgrQs = new URLSearchParams({
      userId: String(u.id || u.userId || 7307),
      userType: String(u.type || u.user_type || 'Sale'),
      userArea: String(area || u.area || 'DONG THAP'),
      source: 'local',
      page: '1',
      limit: '200',
      targetRole: 'PG',
    });
    const mgrRes = await fetchJson(`${BASE_URL}/api/manager/employees?${mgrQs.toString()}`, authHeaders);
    const mgrRows = mgrRes.json?.employees || mgrRes.json?.data || [];
    for (const r of mgrRows) {
      if (r.id || r.user_id) myTeamIds.add(String(r.id || r.user_id));
      if (r.full_name || r.ho_ten) myTeamNames.add(normName(r.full_name || r.ho_ten));
    }
  }

  // Loc Doi tac Online chi giu Sale dang nhap neu co cot sale
  const filterPartnerBySale = (sec) => {
    if (auth.ok && auth.user?.full_name && Array.isArray(sec?.partnerOnline)) {
      const mySaleNorm = normName(auth.user.full_name);
      const filteredPartner = sec.partnerOnline.filter((p) => !p.sale || normName(p.sale) === mySaleNorm);
      sec.partnerOnline = filteredPartner;
      if (sec.totals) sec.totals.partnerOnlineCount = filteredPartner.length;
    }
    return sec;
  };
  filterPartnerBySale(training);

  // Quet san toi da 20 chien dich Training gan nhat co bai hoc de Tab 7 chuyen tuc thi (0 giay)
  const slimTrainingEntry = (sec) => {
    if (!sec) return sec;
    const { tongQuat, partnerTongQuat, internalOnlineSummary, partnerOnlineSummary, ...slim } = sec;
    return slim;
  };
  const trainingByCampaign = {};
  if (training?.campaignId) {
    trainingByCampaign[String(training.campaignId)] = slimTrainingEntry(training);
  }
  if (auth.ok) {
    const preCacheTargets = trainingCatalog
      .filter((c) => (c.internal_lessons?.length || 0) > 0 || (c.partner_lessons?.length || 0) > 0)
      .filter((c) => String(c.id) !== String(training?.campaignId || ''))
      .slice(0, 20);
    console.log(`[Agent 7] Luu san ${preCacheTargets.length} chien dich Training gan nhat...`);
    for (let i = 0; i < preCacheTargets.length; i += 4) {
      const batch = preCacheTargets.slice(i, i + 4);
      const results = await Promise.all(
        batch.map((c) =>
          fetchTrainingSection({
            trainingCampaignId: String(c.id),
            trainingCatalog,
            auth,
            area,
            saleFilter: trainingSale,
          }).catch(() => null)
        )
      );
      for (const sec of results) {
        if (sec && sec.campaignId) {
          trainingByCampaign[String(sec.campaignId)] = slimTrainingEntry(filterPartnerBySale(sec));
        }
      }
    }
    console.log(`[Agent 7] Da luu san tong cong ${Object.keys(trainingByCampaign).length} chien dich Training!`);
  }

  // 2. Quet Truyen thong (quanly_kqtt.html) va chi loc rieng TEAM cua Sale dang nhap
  console.log(`[Agent 6] Quet Truyen thong: type=${mediaCampaignType}, id=${mediaCampaignId || 'auto'}, vung=${vung}, area=${area} (loc team=${myTeamIds.size} NV)`);
  const media = await fetchMediaSection({
    campaignType: mediaCampaignType,
    campaignId: mediaCampaignId,
    vung,
    area,
    mediaCatalog,
  });

  if (myTeamIds.size > 0 || myTeamNames.size > 0) {
    const isInMyTeam = (uid, name) =>
      (uid && myTeamIds.has(String(uid))) || (name && myTeamNames.has(normName(name)));
    const teamEmps = (media.employees || []).filter((e) => isInMyTeam(e.userId, e.fullName));
    const teamProbs = (media.problemLinks || []).filter((l) => isInMyTeam(l.userId, l.fullName));
    const doneCount = teamEmps.filter((e) => e.totalTarget > 0 && e.totalMissing === 0).length;
    const zeroCount = teamEmps.filter((e) => e.totalApproved === 0 && e.totalSubmitted === 0).length;
    media.employees = teamEmps;
    media.problemLinks = teamProbs;
    media.area = `Team ${auth.user?.full_name || 'Của Tôi'} (${area})`;
    media.totals = {
      totalStaff: teamEmps.length,
      doneCount,
      inProgressCount: teamEmps.length - doneCount - zeroCount,
      zeroCount,
      totalApprovedAll: teamEmps.reduce((s, e) => s + e.totalApproved, 0),
      totalTargetAll: teamEmps.reduce((s, e) => s + e.totalTarget, 0),
      totalMissingAll: teamEmps.reduce((s, e) => s + e.totalMissing, 0),
      problemLinkCount: teamProbs.length,
    };
  }

  const aiAnalysis = await generateAiInsight(media, training);
  const updatedAt = getVietnamTimestamp();

  const payload = {
    agent: 'Quản lý Truyền thông & Training',
    updatedAt,
    updatedAtIso: new Date().toISOString(),
    sourceUrls: {
      kqtt: `${BASE_URL}/quanly_kqtt.html`,
      campaign: `${BASE_URL}/quanly.html?view=campaign`,
    },
    catalogs: {
      media: {
        a2o: mediaCatalog.a2o.map((c) => ({
          id: c.id,
          name: c.name,
          programs: (c.programs || []).map((p) => ({ id: p.id, name: p.name, platform: p.platform || '' })),
        })),
        fm: mediaCatalog.fm.map((c) => ({
          id: c.id,
          name: c.name,
          programs: (c.programs || []).map((p) => ({ id: p.id, name: p.name, platform: p.platform || '' })),
        })),
        noibo: mediaCatalog.noibo.map((c) => ({
          id: c.id,
          name: c.name,
          programs: (c.programs || []).map((p) => ({ id: p.id, name: p.name, platform: p.platform || '' })),
        })),
      },
      training: trainingCatalog.map((c) => ({
        id: c.id,
        name: c.name,
        hasInternal: (c.internal_lessons || []).length > 0,
        hasPartner: (c.partner_lessons || []).length > 0,
      })),
      locations,
    },
    media,
    training,
    trainingByCampaign,
    aiAnalysis,
  };

  saveDashboardJson('truyen-thong-training.json', payload);
  console.log(
    `[Agent 6] XONG! Truyen thong (${media.campaignName}): ${media.totals?.doneCount}/${media.totals?.totalStaff} NV xong | Training (${training.campaignName || '-'}): auth=${training.authenticated}, staff=${training.totals?.totalStaff || 0}`
  );

  if (shouldSendTelegram()) {
    const msg = [
      `🎓 <b>AGENT 6 — TRUYỀN THÔNG &amp; TRAINING</b>`,
      `⏱ ${escapeHtml(updatedAt)} · Khu vực: <b>${escapeHtml(area)}</b>`,
      `📣 <b>Truyền thông (${escapeHtml(media.campaignName || '')}):</b> ${media.totals?.doneCount || 0}/${media.totals?.totalStaff || 0} NV xong · Thiếu ${media.totals?.totalMissingAll || 0} bài · ${media.totals?.problemLinkCount || 0} link lỗi`,
      training.authenticated
        ? `🎯 <b>Training (${escapeHtml(training.campaignName || '')}):</b> ${training.totals?.allDoneCount || 0}/${training.totals?.totalStaff || 0} NV hoàn thành hết`
        : `⚠️ <b>Training:</b> ${escapeHtml(training.error || 'Chưa đăng nhập')}`,
    ].join('\n');
    await sendTelegramMessage(msg);
  }
}

main().catch((err) => {
  console.error('[Agent 6] Loi nghiem trong:', err);
  process.exit(1);
});
