import fs from 'node:fs';
import path from 'node:path';
import { fetchDashboardData } from './fetch-dashboard.mjs';
import { generateEveningAnalysis, generateMorningAnalysis } from '../lib/gemini-analyst.mjs';
import { escapeHtml, sendTelegramMessage } from '../lib/telegram.mjs';
import { getRecentReports, saveDailyReport } from '../lib/supabase.mjs';
import { formatDateVN, getVietnamDate, getVietnamTimestamp } from '../lib/date-vn.mjs';
import { saveDashboardJson, shouldSendTelegram } from '../lib/dashboard-json.mjs';

function parseArgs() {
  const args = process.argv.slice(2);
  const out = { mode: 'auto', date: null, dryRun: false };
  for (const arg of args) {
    if (arg.startsWith('--mode=')) out.mode = arg.split('=')[1];
    else if (arg.startsWith('--date=')) out.date = arg.split('=')[1];
    else if (arg === '--dry-run') out.dryRun = true;
  }
  return out;
}

function formatBrandLines(teamTotals = [], revenueShare = [], soShare = []) {
  const revShareMap = new Map(revenueShare.map((x) => [x.brand.toLowerCase(), x.value]));
  const soShareMap = new Map(soShare.map((x) => [x.brand.toLowerCase(), x.value]));

  if (teamTotals.length === 0) {
    return '<i>(Chưa có dữ liệu bảng tổng hợp)</i>';
  }

  return teamTotals
    .map((item) => {
      const key = item.brand.replace(/\s*ĐT$/i, '').toLowerCase();
      const revPct = revShareMap.get(key)?.match(/\(([^)]+)\)/)?.[1];
      const soPct = soShareMap.get(key)?.match(/\(([^)]+)\)/)?.[1];
      const pctNote = revPct || soPct ? ` <i>(DT ${revPct || '-'} · SL ${soPct || '-'})</i>` : '';
      const prefix = /OPPO/i.test(item.brand)
        ? '🟢'
        : /TỔNG HÃNG/i.test(item.brand)
        ? '📌'
        : item.isOppoLower
        ? '🔴'
        : '▪️';
      return `${prefix} <b>${escapeHtml(item.brand)}</b>: ${escapeHtml(item.revenueText)} | ${escapeHtml(
        item.soText
      )}${pctNote}`;
    })
    .join('\n');
}

function formatHeroModelsBlock(baoSo = {}) {
  const hm = baoSo?.heroModels;
  if (!hm) return '';
  const a7 = hm.a7Pro || { qty: 0, revTr: 0 };
  const r16 = hm.reno16 || { qty: 0, revTr: 0 };
  return [
    `🌟 <b>MODEL CHỦ LỰC OPPO TRONG NGÀY:</b>`,
    `• <b>OPPO A7 Pro:</b> <b>${a7.qty} máy</b>${a7.revTr ? ` (${a7.revTr} tr)` : ''}`,
    `• <b>OPPO Reno 16:</b> <b>${r16.qty} máy</b>${r16.revTr ? ` (${r16.revTr} tr)` : ''}`,
  ].join('\n');
}

function buildEveningReportHtml(data, aiAnalysis) {
  const dateVN = formatDateVN(data.targetDate);
  const { teamTotals = [], revenueShareByBrand = [], soShareByBrand = [], kpiCards = [] } =
    data.ketQua || {};

  const brandBlock = formatBrandLines(teamTotals, revenueShareByBrand, soShareByBrand);
  const shareCard = kpiCards[3] ? `\n🎯 <b>Target & Share:</b> ${escapeHtml(kpiCards[3])}` : '';
  const heroBlock = formatHeroModelsBlock(data.baoSo);

  return [
    `🌙 <b>BÁO CÁO 21H TỐI — TỔNG HỢP TẤT CẢ CÁC HÃNG</b>`,
    `📅 Ngày: <b>${escapeHtml(dateVN)}</b> · ⏱ Cập nhật: ${escapeHtml(getVietnamTimestamp())}`,
    shareCard,
    '',
    heroBlock,
    '',
    `📊 <b>DOANH THU & SỐ LƯỢNG BÁN (S.O) THEO HÃNG:</b>`,
    brandBlock,
    '',
    aiAnalysis ? `🤖 <b>Nhận xét nhanh:</b>\n${escapeHtml(aiAnalysis)}` : '',
    '',
    `<i>💬 Nhắn trực tiếp tại đây để hỏi chi tiết hoặc gõ /capnhat để quét lại số mới nhất.</i>`,
  ]
    .filter(Boolean)
    .join('\n');
}

function buildMorningReportHtml(data, aiAnalysis) {
  const dateVN = formatDateVN(data.targetDate);
  const { teamTotals = [], revenueShareByBrand = [], soShareByBrand = [], weakShops = [], kpiCards = [] } =
    data.ketQua || {};
  const baoSo = data.baoSo || {};

  // 1. Phan ai chua bao so tong
  const pgList = (baoSo.unreportedPGs || [])
    .map((p, i) => `  ${i + 1}. <b>${escapeHtml(p.name)}</b>${p.shop ? ` — ${escapeHtml(p.shop)}` : ''}`)
    .join('\n');

  const zeroPgList = (baoSo.unreportedZeroPgShops || [])
    .slice(0, 15)
    .map((s) => `  • ${escapeHtml(s)}`)
    .join('\n');

  const fallbackDropdown =
    !pgList && !zeroPgList && (baoSo.unreportedShopsFromDropdown || []).length > 0
      ? baoSo.unreportedShopsFromDropdown
          .slice(0, 15)
          .map((s) => `  • ${escapeHtml(s)}`)
          .join('\n')
      : '';

  const missingSection = [
    `🚨 <b>1. TÌNH HÌNH BÁO SỐ TỔNG (${escapeHtml(dateVN)}):</b>`,
    baoSo.progressText ? `📌 ${escapeHtml(baoSo.progressText)}` : '',
    pgList ? `❌ <b>PG chưa báo số (${baoSo.unreportedPGs.length}):</b>\n${pgList}` : '✅ Không còn PG nào chưa báo số.',
    zeroPgList
      ? `⚠️ <b>Shop 0 PG chưa có số (${baoSo.unreportedZeroPgShops.length}):</b>\n${zeroPgList}`
      : '',
    fallbackDropdown ? `⚠️ <b>Shop trạng thái [CHƯA BÁO]:</b>\n${fallbackDropdown}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  // 2. Phan so sanh OPPO vs cac hang khac
  const brandBlock = formatBrandLines(teamTotals, revenueShareByBrand, soShareByBrand);
  const shareCard = kpiCards[3] ? `🎯 <b>${escapeHtml(kpiCards[3])}</b>` : '';

  const weakShopsText =
    weakShops.length > 0
      ? `🔴 <b>Shop OPPO đang thấp hơn hãng khác (${weakShops.length}):</b>\n` +
        weakShops
          .slice(0, 10)
          .map(
            (s) =>
              `  • <b>${escapeHtml(s.shopName)}</b> (OPPO: ${escapeHtml(s.oppoSummary)}) — Thua: ${escapeHtml(
                s.beatingBrands.join(', ')
              )}`
          )
          .join('\n')
      : '🟢 Chưa ghi nhận shop nào OPPO thấp hơn hãng khác.';

  const heroBlock = formatHeroModelsBlock(baoSo);

  return [
    `☀️ <b>BÁO CÁO 08H SÁNG — CHƯA BÁO SỐ & ĐÁNH GIÁ OPPO</b>`,
    `📅 Dữ liệu ngày: <b>${escapeHtml(dateVN)}</b> · ⏱ Cập nhật: ${escapeHtml(getVietnamTimestamp())}`,
    '',
    missingSection,
    '',
    heroBlock,
    '',
    `⚔️ <b>2. SO SÁNH OPPO VS CÁC HÃNG KHÁC:</b>`,
    shareCard,
    brandBlock,
    '',
    weakShopsText,
    '',
    aiAnalysis ? `🤖 <b>Đánh giá & Gợi ý hành động:</b>\n${escapeHtml(aiAnalysis)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function saveMarkdownArchive(mode, targetDate, htmlText) {
  const plain = htmlText.replace(/<[^>]+>/g, '');
  const dailyDirCandidate = fs.existsSync(path.resolve('báo cáo ngày '))
    ? path.resolve('báo cáo ngày ')
    : path.resolve('reports/daily');

  fs.mkdirSync(dailyDirCandidate, { recursive: true });
  const fileName = `${targetDate}-${mode === 'morning' ? '08h' : '21h'}.md`;
  const filePath = path.join(dailyDirCandidate, fileName);
  fs.writeFileSync(filePath, `# Báo cáo ${mode} ngày ${targetDate}\n\n${plain}\n`, 'utf8');
  console.log(`[Archive] Da luu bao cao tai: ${filePath}`);
}

async function runWeeklySummary(dryRun) {
  const reports = await getRecentReports(7);
  if (!reports.length) {
    const msg = '📅 Chưa có dữ liệu 7 ngày gần nhất trong Supabase để tổng hợp báo cáo tuần.';
    if (!dryRun) await sendTelegramMessage(msg);
    else console.log(msg);
    return;
  }

  const lines = reports
    .filter((r) => r.report_type === 'evening')
    .slice(0, 7)
    .map((r) => {
      const oppo = r.raw_data?.ketQua?.teamTotals?.find((x) => /OPPO/i.test(x.brand));
      const total = r.raw_data?.ketQua?.teamTotals?.find((x) => /TỔNG HÃNG/i.test(x.brand));
      return `• <b>${formatDateVN(r.report_date)}</b>: OPPO ${escapeHtml(oppo?.revenueText || '-')} (${escapeHtml(
        oppo?.soText || '-'
      )}) / Tổng hãng ${escapeHtml(total?.revenueText || '-')}`;
    });

  const msg = [
    `📆 <b>TỔNG HỢP BÁO CÁO TUẦN (7 NGÀY GẦN NHẤT)</b>`,
    lines.join('\n') || 'Chưa có bản chốt 20h nào trong tuần.',
  ].join('\n\n');

  if (!dryRun) await sendTelegramMessage(msg);
  else console.log(msg);
}

function getVietnamHour() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  return h === 24 ? 0 : h;
}

async function main() {
  const { mode, date, dryRun } = parseArgs();

  if (mode === 'weekly') {
    await runWeeklySummary(dryRun);
    return;
  }

  // Quy tac khung gio VN (GMT+7):
  // - Tu 20h tro di (20h-21h+): lay ngay hom do (offset = 0, mode = evening)
  // - Truoc 20h: lay ngay hom truoc -1 (offset = -1, mode = morning)
  // Ap dung cho moi lan chay khong chi dinh --date cu the (ke ca tab cu gui mode=evening luc sang)
  const vnHour = getVietnamHour();
  let effectiveMode;
  let defaultOffset;
  if (date) {
    effectiveMode = mode === 'morning' ? 'morning' : 'evening';
    defaultOffset = 0;
  } else if (vnHour >= 20) {
    effectiveMode = 'evening';
    defaultOffset = 0;
  } else {
    effectiveMode = 'morning';
    defaultOffset = -1;
  }
  console.log(`[Agent] Gio VN hien tai: ${vnHour}h (GMT+7) -> effectiveMode=${effectiveMode}, offset=${defaultOffset}`);

  const targetDate = date || getVietnamDate(defaultOffset);
  console.log(`[Agent] Bat dau chay mode=${effectiveMode}, targetDate=${targetDate}`);

  const data = await fetchDashboardData({
    targetDate,
    includeMissingCheck: true,
  });

  const aiAnalysis =
    effectiveMode === 'morning'
      ? await generateMorningAnalysis(data)
      : await generateEveningAnalysis(data);

  const reportHtml =
    effectiveMode === 'morning'
      ? buildMorningReportHtml(data, aiAnalysis)
      : buildEveningReportHtml(data, aiAnalysis);

  saveMarkdownArchive(effectiveMode, targetDate, reportHtml);

  saveDashboardJson('so-ban.json', {
    agent: 'Agent Số Bán',
    mode: effectiveMode,
    targetDate,
    targetDateVN: formatDateVN(targetDate),
    updatedAt: getVietnamTimestamp(),
    updatedAtIso: new Date().toISOString(),
    ketQua: data.ketQua,
    baoSo: data.baoSo,
    aiAnalysis,
  });

  await saveDailyReport({
    reportDate: targetDate,
    reportType: effectiveMode === 'morning' ? 'morning' : 'evening',
    summaryText: reportHtml,
    aiAnalysis,
    rawData: data,
  });

  if (dryRun || !shouldSendTelegram()) {
    console.log('[Agent] Bo qua gui Telegram (dry-run hoac SKIP_TELEGRAM=true).');
  } else {
    await sendTelegramMessage(reportHtml);
    console.log('[Agent] Da gui bao cao thanh cong qua Telegram!');
  }
}

main().catch(async (err) => {
  console.error('[Agent] Loi nghiem trong:', err);
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_ALLOWED_CHAT_ID) {
    await sendTelegramMessage(
      `⚠️ <b>Agent gặp lỗi khi lấy báo cáo OPPO Dashboard:</b>\n<code>${escapeHtml(err.message)}</code>`
    ).catch(() => {});
  }
  process.exit(1);
});
