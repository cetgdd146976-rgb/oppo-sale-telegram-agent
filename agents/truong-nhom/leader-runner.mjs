import fs from 'node:fs';
import path from 'node:path';
import { getVietnamTimestamp } from '../../lib/date-vn.mjs';
import { saveDashboardJson } from '../../lib/dashboard-json.mjs';

/**
 * TRUONG NHOM AGENT
 * - Nhom SALE: Agent 1 (So Ban), 2 (Bao Cao Tong), 3 (Danh Gia Shop), 4 (Ton Kho)
 * - Nhom TRAINER: Agent 5 (TikTok), 6 (Truyen Thong & Training)
 * Nhiem vu: (1) Quan ly viec - giao viec (kich hoat) cac Agent trong nhom, theo doi ket qua chay,
 *           phat hien Agent loi / du lieu cu. (2) Tong hop tat ca thanh 1 bao cao duy nhat.
 */

const REPO = process.env.GITHUB_REPOSITORY || 'cetgdd146976-rgb/oppo-sale-telegram-agent';
const GH_TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
const DATA_DIR = path.resolve(process.cwd(), 'public', 'data');
const STALE_HOURS = 26;

function getSavedOTrainingInputs() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'truyen-thong-training.json'), 'utf8'));
    const t = String(raw?.media?.campaignType || 'noibo').toLowerCase();
    return {
      media_campaign_type: t === 'internal' ? 'noibo' : t,
      media_campaign_id: String(raw?.media?.campaignId || ''),
      vung: 'MIEN NAM',
      area: 'DONG THAP',
      training_campaign_id: String(raw?.training?.campaignId || ''),
      skip_telegram: 'true',
    };
  } catch {
    return { media_campaign_type: 'noibo', vung: 'MIEN NAM', area: 'DONG THAP', skip_telegram: 'true' };
  }
}

const fmtPct = (v) => {
  if (v === undefined || v === null || v === '') return '-';
  const s = String(v).trim();
  return s.endsWith('%') ? s : `${s}%`;
};

function vnHour() {
  const h = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', hour12: false }).format(new Date())
  );
  return h === 24 ? 0 : h;
}

const GROUPS = {
  sale: {
    key: 'sale',
    title: 'Trưởng nhóm SALE',
    icon: '💼',
    members: [
      { key: 'so-ban', no: 1, label: 'Agent Số Bán', workflow: 'daily-agent.yml', inputs: () => ({ mode: 'auto', skip_telegram: 'true' }) },
      { key: 'bao-cao-tong', no: 2, label: 'Agent Báo Cáo Tổng', workflow: 'summary-agent.yml', inputs: () => ({ skip_telegram: 'true' }) },
      {
        key: 'danh-gia-shop',
        no: 3,
        label: 'Agent Đánh Giá Shop',
        workflow: 'shop-eval-agent.yml',
        inputs: () => ({ mode: vnHour() >= 20 ? 'evening' : 'morning', skip_telegram: 'true' }),
      },
      { key: 'ton-kho', no: 4, label: 'Agent Tồn Kho', workflow: 'inventory-agent.yml', inputs: () => ({ skip_telegram: 'true' }) },
    ],
  },
  trainer: {
    key: 'trainer',
    title: 'Trưởng nhóm TRAINER',
    icon: '🎓',
    members: [
      { key: 'tiktok', no: 5, label: 'Agent TikTok', workflow: 'tiktok-agent.yml', inputs: () => ({ skip_telegram: 'true' }) },
      {
        key: 'truyen-thong-training',
        no: 6,
        label: 'Agent Truyền Thông & Training',
        workflow: 'otraining-agent.yml',
        inputs: () => getSavedOTrainingInputs(),
      },
    ],
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function gh(pathname, options = {}) {
  const res = await fetch(`https://api.github.com/repos/${REPO}${pathname}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { ok: res.ok, status: res.status, json, text };
}

async function getLatestRun(workflow) {
  if (!GH_TOKEN) return null;
  const r = await gh(`/actions/workflows/${workflow}/runs?per_page=1`);
  return r.json?.workflow_runs?.[0] || null;
}

/** Giao viec: kich hoat cac Agent trong nhom va cho tat ca chay xong */
async function dispatchAndWait(members) {
  const results = {};
  if (!GH_TOKEN) {
    console.warn('[Truong nhom] Khong co GH_TOKEN -> bo qua buoc giao viec, chi tong hop.');
    return results;
  }
  const startedAt = Date.now() - 5000;

  for (const m of members) {
    const r = await gh(`/actions/workflows/${m.workflow}/dispatches`, {
      method: 'POST',
      body: JSON.stringify({ ref: 'main', inputs: m.inputs() }),
    });
    results[m.key] = { dispatched: r.ok, dispatchStatus: r.status };
    console.log(`[Truong nhom] Giao viec ${m.label} (${m.workflow}) -> HTTP ${r.status}`);
    await sleep(1500);
  }

  const deadline = Date.now() + 16 * 60 * 1000;
  const pending = new Set(members.filter((m) => results[m.key]?.dispatched).map((m) => m.key));
  await sleep(15000);

  while (pending.size > 0 && Date.now() < deadline) {
    for (const m of members) {
      if (!pending.has(m.key)) continue;
      const r = await gh(`/actions/workflows/${m.workflow}/runs?per_page=5&event=workflow_dispatch`);
      const run = (r.json?.workflow_runs || []).find((x) => new Date(x.created_at).getTime() >= startedAt);
      if (!run) continue;
      if (run.status === 'completed') {
        results[m.key] = { ...results[m.key], conclusion: run.conclusion, runUrl: run.html_url };
        pending.delete(m.key);
        console.log(`[Truong nhom] ${m.label} xong: ${run.conclusion}`);
      }
    }
    if (pending.size > 0) await sleep(15000);
  }
  for (const key of pending) {
    results[key] = { ...results[key], conclusion: 'timeout' };
  }
  return results;
}

async function loadMemberJson(key) {
  // Uu tien doc ban moi nhat tren GitHub (sau khi cac Agent vua commit)
  if (GH_TOKEN) {
    const r = await fetch(`https://api.github.com/repos/${REPO}/contents/public/data/${key}.json?ref=main&t=${Date.now()}`, {
      headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github.raw+json' },
    }).catch(() => null);
    if (r?.ok) {
      try {
        return await r.json();
      } catch {}
    }
  }
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, `${key}.json`), 'utf8'));
  } catch {
    return null;
  }
}

function hoursSince(iso) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return (Date.now() - t) / 3600000;
}

async function buildMemberHealth(member, data, dispatchResult) {
  const lastRun = dispatchResult?.conclusion
    ? { conclusion: dispatchResult.conclusion, url: dispatchResult.runUrl || '' }
    : await getLatestRun(member.workflow).then((r) =>
        r ? { conclusion: r.status === 'completed' ? r.conclusion : r.status, url: r.html_url } : null
      );

  const age = hoursSince(data?.updatedAtIso);
  const issues = [];
  if (!data) issues.push('Chưa có dữ liệu');
  if (lastRun && lastRun.conclusion && !['success', 'in_progress', 'queued'].includes(lastRun.conclusion)) {
    issues.push(
      member.key === 'ton-kho'
        ? 'Lần chạy gần nhất bị lỗi (thường do Cookie ERP hết hạn → cập nhật Secret ERP_COOKIE)'
        : `Lần chạy gần nhất: ${lastRun.conclusion}`
    );
  }
  if (age !== null && age > STALE_HOURS) issues.push(`Dữ liệu cũ ${Math.round(age)} giờ`);
  if (member.key === 'truyen-thong-training' && data?.training && data.training.authenticated === false) {
    issues.push('Chưa đăng nhập được OTraining (kiểm tra OTRAINING_USERNAME/PASSWORD)');
  }
  if (member.key === 'ton-kho' && data && data.sheetSynced === false) {
    issues.push('Chưa đổ được Google Sheet tồn kho');
  }

  return {
    key: member.key,
    no: member.no,
    label: member.label,
    updatedAt: data?.updatedAt || '—',
    ageHours: age !== null ? Math.round(age * 10) / 10 : null,
    lastRun,
    ok: issues.length === 0,
    issues,
  };
}

// ======================= NHOM SALE =======================
function buildSaleReport(d) {
  const soBan = d['so-ban'];
  const tong = d['bao-cao-tong'];
  const shop = d['danh-gia-shop'];
  const kho = d['ton-kho'];
  const lines = [];
  const highlights = {};

  // 1. So ban ngay
  if (soBan) {
    const oppo = (soBan.ketQua?.teamTotals || []).find((x) => /OPPO/i.test(x.brand));
    const total = (soBan.ketQua?.teamTotals || []).find((x) => /TỔNG HÃNG/i.test(x.brand));
    const hm = soBan.baoSo?.heroModels || {};
    const unrep = soBan.baoSo?.unreportedPGs || [];
    highlights.dayOppo = { date: soBan.targetDateVN, rev: oppo?.revenueText || '-', so: oppo?.soText || '-' };
    lines.push(`1️⃣ SỐ BÁN NGÀY ${soBan.targetDateVN || ''}:`);
    lines.push(`• OPPO: ${oppo?.revenueText || '-'} | ${oppo?.soText || '-'}${total ? ` (Tổng hãng: ${total.revenueText} | ${total.soText})` : ''}`);
    lines.push(`• A7 Pro: ${hm.a7Pro?.qty ?? 0} máy · Reno 16: ${hm.reno16?.qty ?? 0} máy`);
    lines.push(
      unrep.length
        ? `• Chưa báo số (${unrep.length}): ${unrep.map((p) => p.name).join(', ')}`
        : '• Tất cả PG đã báo số ✅'
    );
  }

  // 2. Luy ke thang
  if (tong) {
    const op = tong.mtd?.oppoPhone || {};
    const seg = tong.seg1020 || {};
    lines.push('');
    lines.push(`2️⃣ LŨY KẾ THÁNG (${tong.periodLabel || ''}):`);
    lines.push(`• OPPO: ${op.qty ?? '-'} máy (${fmtPct(op.qtyShare)}) · ${op.revText || '-'} (${fmtPct(op.revShare)})`);
    lines.push(`• Phân khúc 10–20tr: OPPO ${seg.oppo?.qty ?? '-'}/${seg.totalQty ?? '-'} máy (${fmtPct(seg.oppo?.qtyShare)})`);
    lines.push(`• Reno 16: ${tong.heroModels?.reno16?.qty ?? 0} máy · A7 Pro: ${tong.heroModels?.a7Pro?.qty ?? 0} máy`);
    highlights.mtd = { qty: op.qty, share: op.qtyShare, rev: op.revText, seg1020Share: seg.oppo?.qtyShare };
  }

  // 3. Danh gia shop PG
  if (shop) {
    const shops = shop.shops || [];
    const lower = shops.filter((s) => /thấp/i.test(String(s.vsVivoStatus || '')));
    const higher = shops.filter((s) => /cao/i.test(String(s.vsVivoStatus || '')));
    lines.push('');
    lines.push(`3️⃣ SHOP CÓ PG (${shops.length} shop · ${shop.periodLabel || ''}):`);
    lines.push(`• Cao hơn vivo: ${higher.length} shop · Thấp hơn vivo: ${lower.length} shop`);
    if (lower.length) {
      lines.push(
        `• Cần đẩy: ${lower
          .slice(0, 5)
          .map((s) => `${String(s.shopName).split(' - ').pop()} (${s.diffVivoQty > 0 ? '+' : ''}${s.diffVivoQty ?? ''})`)
          .join(', ')}`
      );
    }
    highlights.shop = { total: shops.length, lowerThanVivo: lower.length };
  }

  // 4. Ton kho
  if (kho) {
    const t = kho.totals || {};
    const topTransit = (kho.topModelsInTransit || [])[0];
    const fast = (kho.fastSellingStores || []).slice(0, 3);
    lines.push('');
    lines.push(`4️⃣ TỒN KHO ERP (${t.storeCount ?? '-'} siêu thị):`);
    lines.push(`• Tồn: ${t.totalStock ?? '-'} máy · Đang về: ${t.totalInTransit ?? '-'} máy`);
    if (topTransit) lines.push(`• Về nhiều nhất: ${topTransit.model} (${topTransit.totalQty} máy)`);
    if (fast.length) {
      lines.push(
        `• Bán nhanh: ${fast.map((s) => `${String(s.storeName).split(' - ').pop()} (${s.avgActivated7d}/ngày, còn ~${s.estimatedDays ?? '-'} ngày)`).join(', ')}`
      );
    }
    highlights.kho = { stock: t.totalStock, inTransit: t.totalInTransit };
  }

  return { lines, highlights };
}

// ======================= NHOM TRAINER =======================
function buildTrainerReport(d) {
  const tt = d['tiktok'];
  const ot = d['truyen-thong-training'];
  const lines = [];
  const highlights = {};

  if (tt) {
    const t = tt.totals || {};
    const target = tt.monthTarget || 20;
    const zero = (tt.results || []).filter((r) => (r.monthCount || 0) === 0).map((r) => r.name);
    const low = (tt.results || [])
      .filter((r) => (r.monthCount || 0) > 0 && (r.monthCount || 0) < target / 2)
      .map((r) => `${r.name} (${r.monthCount}/${target})`);
    lines.push(`1️⃣ TIKTOK #OppoĐồngTháp THÁNG ${(tt.yearMonth || '').slice(5)} (Target ${target}/NV):`);
    lines.push(`• Tổng: ${t.totalMonthVideos ?? 0} video · Đạt target: ${t.achievedMonthCount ?? 0}/${t.totalStaff ?? 0} NV`);
    if (zero.length) lines.push(`• Chưa đăng (${zero.length}): ${zero.join(', ')}`);
    if (low.length) lines.push(`• Dưới 50%: ${low.join(', ')}`);
    highlights.tiktok = { total: t.totalMonthVideos, achieved: t.achievedMonthCount, zero: zero.length };
  }

  if (ot) {
    const m = ot.media || {};
    const mt = m.totals || {};
    const missMedia = (m.employees || []).filter((e) => e.totalMissing > 0).map((e) => `${e.fullName} (thiếu ${e.totalMissing})`);
    lines.push('');
    lines.push(`2️⃣ TRUYỀN THÔNG — ${m.campaignName || ''}:`);
    lines.push(`• Hoàn thành: ${mt.doneCount ?? 0}/${mt.totalStaff ?? 0} NV · Thiếu ${mt.totalMissingAll ?? 0} bài · Link lỗi: ${mt.problemLinkCount ?? 0}`);
    if (missMedia.length) lines.push(`• Còn thiếu: ${missMedia.join(', ')}`);

    const tr = ot.training || {};
    if (tr.authenticated) {
      const trt = tr.totals || {};
      const missTrain = (tr.internalStaff || [])
        .filter((s) => !s.isAllDone)
        .map((s) => `${s.fullName} (${(s.missingItems || []).join(', ')})`);
      lines.push('');
      lines.push(`3️⃣ TRAINING — ${tr.campaignName || ''}:`);
      lines.push(
        `• Hoàn thành tất cả: ${trt.allDoneCount ?? 0}/${trt.totalStaff ?? 0} NV · Test Online: ${trt.onlineDoneCount ?? 0} · Luyện AI: ${trt.aiDoneCount ?? 0} · Check Shop: ${trt.checkDoneCount ?? 0}`
      );
      if (missTrain.length) lines.push(`• Còn thiếu: ${missTrain.join('; ')}`);
      highlights.training = { done: trt.allDoneCount, total: trt.totalStaff };
    }
    highlights.media = { done: mt.doneCount, total: mt.totalStaff, missing: mt.totalMissingAll };
  }

  return { lines, highlights };
}

async function generateLeaderComment(groupTitle, reportText, healthList) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return '';
  try {
    const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const problems = healthList.filter((h) => !h.ok).map((h) => `${h.label}: ${h.issues.join('; ')}`);
    const prompt = `Bạn là ${groupTitle} của OPPO Đồng Tháp, quản lý các Agent cấp dưới.
Đây là báo cáo tổng hợp từ các Agent trong nhóm:
${reportText}

Tình trạng Agent: ${problems.length ? problems.join(' | ') : 'Tất cả Agent chạy ổn định'}

Viết 3-4 gạch đầu dòng (tiếng Việt, ngắn gọn, KHÔNG bịa số):
1. Đánh giá chung tình hình nhóm hôm nay.
2. Điểm cần chú ý / rủi ro lớn nhất.
3. 1-2 việc cụ thể cần giao / nhắc ngay hôm nay.
Chỉ dùng dấu "• " và văn bản thuần.`;
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      }
    );
    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    return text.trim();
  } catch (err) {
    console.error('[Truong nhom] Loi Gemini:', err.message);
    return '';
  }
}

async function runGroup(group, runMembers) {
  console.log(`\n===== ${group.title} (${runMembers ? 'giao việc + tổng hợp' : 'chỉ tổng hợp'}) =====`);
  const dispatch = runMembers ? await dispatchAndWait(group.members) : {};

  const data = {};
  for (const m of group.members) data[m.key] = await loadMemberJson(m.key);

  const health = [];
  for (const m of group.members) health.push(await buildMemberHealth(m, data[m.key], dispatch[m.key]));

  const { lines, highlights } = group.key === 'sale' ? buildSaleReport(data) : buildTrainerReport(data);
  const updatedAt = getVietnamTimestamp();
  const okCount = health.filter((h) => h.ok).length;

  const header = [
    `${group.icon} BÁO CÁO ${group.title.toUpperCase()} — ${updatedAt}`,
    `🤖 Agent trong nhóm: ${okCount}/${health.length} hoạt động tốt`,
  ];
  const problemLines = health.filter((h) => !h.ok).map((h) => `⚠️ ${h.label}: ${h.issues.join('; ')}`);
  const reportText = [...header, ...problemLines, '', ...lines].join('\n');

  const aiComment = await generateLeaderComment(group.title, reportText, health);

  return {
    key: group.key,
    title: group.title,
    icon: group.icon,
    updatedAt,
    updatedAtIso: new Date().toISOString(),
    ranMembers: runMembers,
    memberKeys: group.members.map((m) => m.key),
    health,
    okCount,
    totalMembers: health.length,
    highlights,
    reportText,
    aiComment,
  };
}

async function main() {
  const groupArg = (process.env.LEADER_GROUP || 'all').trim().toLowerCase();
  const runMembers = String(process.env.RUN_MEMBERS || 'false').toLowerCase() === 'true';
  const keys = groupArg === 'all' ? ['sale', 'trainer'] : [groupArg].filter((k) => GROUPS[k]);
  if (!keys.length) throw new Error(`Nhom khong hop le: ${groupArg}`);

  let existing = {};
  try {
    existing = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'truong-nhom.json'), 'utf8'));
  } catch {}

  const groups = { ...(existing.groups || {}) };
  if (runMembers && keys.length > 1) {
    // Giao viec song song cho 2 nhom
    const results = await Promise.all(keys.map((k) => runGroup(GROUPS[k], true)));
    results.forEach((g) => (groups[g.key] = g));
  } else {
    for (const k of keys) groups[k] = await runGroup(GROUPS[k], runMembers);
  }

  saveDashboardJson('truong-nhom.json', {
    agent: 'Trưởng Nhóm Agent',
    updatedAt: getVietnamTimestamp(),
    updatedAtIso: new Date().toISOString(),
    groups,
  });
  for (const k of keys) {
    console.log(`\n${groups[k].reportText}\n`);
  }
}

main().catch((err) => {
  console.error('[Truong nhom] Loi nghiem trong:', err);
  process.exit(1);
});
