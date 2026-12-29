import { formatDateVN, getVietnamDate, getVietnamTimestamp } from '../../lib/date-vn.mjs';
import { saveDashboardJson, shouldSendTelegram } from '../../lib/dashboard-json.mjs';
import { escapeHtml, sendTelegramMessage } from '../../lib/telegram.mjs';

const SOURCE_URL = 'https://oppo-lich-doi-ngu.netlify.app/';
const SUPABASE_URL = 'https://vttyeplynzpnjuehhbjt.supabase.co';
const SUPABASE_KEY = 'sb_publishable_I1cSWdvmvO7kRsw7FEjS_A_ha44kvPn';
const CLOUD_ROW_KEY = 'shared-schedule';

const STORES = [
  {
    id: 'tgd-677',
    name: 'TGDĐ - 677 - TGD_DTH_HNG - Hùng Vương (Hồng Ngự)',
    shortName: 'TGDĐ Hùng Vương (HN)',
    brand: 'TGDĐ',
    staff: [
      { id: 'doan-linh', name: 'ĐOÀN VŨ LINH' },
      { id: 'diem-trang', name: 'ĐẶNG THỊ DIỄM TRANG' },
    ],
  },
  {
    id: 'tgd-1311',
    name: 'TGDĐ - 1311 - ĐML_DTH_HNG - An Thạnh',
    shortName: 'ĐML An Thạnh',
    brand: 'TGDĐ',
    staff: [{ id: 'truong-an', name: 'NGUYỄN THỊ TRƯỜNG AN' }],
  },
  {
    id: 'tgd-1073',
    name: 'TGDĐ - 1073 - TGD_DTH_THO - 50 Nguyễn Huệ',
    shortName: 'TGDĐ 50 Nguyễn Huệ',
    brand: 'TGDĐ',
    staff: [
      { id: 'nhu-y-pham', name: 'PHẠM THỊ NHƯ Ý' },
      { id: 'nhu-y-dang', name: 'ĐẶNG NHƯ Ý' },
    ],
  },
  {
    id: 'tgd-2315',
    name: 'TGDĐ - 2315 - ĐMM_DTH_TNO - An Long',
    shortName: 'ĐMM An Long (2315)',
    brand: 'TGDĐ',
    staff: [{ id: 'nhu-quynh', name: 'HỒ THỊ NHƯ QUỲNH' }],
  },
  {
    id: 'tgd-2537',
    name: 'TGDĐ - 2537 - ĐML_DTH_THO - 74 Nguyễn Huệ',
    shortName: 'ĐML 74 Nguyễn Huệ',
    brand: 'TGDĐ',
    staff: [{ id: 'vu-luan', name: 'NGUYỄN VĂN VŨ LUÂN' }],
  },
  {
    id: 'tgd-7303',
    name: 'TGDĐ - 7303 - ĐMS_DTH_HNG - Thường Thới Tiền',
    shortName: 'ĐMS Thường Thới Tiền',
    brand: 'TGDĐ',
    staff: [{ id: 'ngoc-khanh', name: 'NGUYỄN THỊ NGỌC KHÁNH' }],
  },
  {
    id: 'viettel-dtp20',
    name: 'Viettel - DTP20, X, 02 Hùng Vương, Hồng Ngự',
    shortName: 'Viettel 02 Hùng Vương',
    brand: 'Viettel',
    staff: [{ id: 'hoang-phuong-linh', name: 'VÕ HOÀNG PHƯƠNG LINH' }],
  },
  {
    id: 'tgd-9255',
    name: 'TGDĐ - 9255 - TGD_DTH_TNO - An Long',
    shortName: 'TGDĐ An Long (9255)',
    brand: 'TGDĐ',
    staff: [{ id: 'thuy-trang', name: 'LA THỊ THÙY TRANG' }],
  },
  {
    id: 'cho-lon-ka-hong-ngu',
    name: 'Điện máy Chợ Lớn_KA Hồng Ngự',
    shortName: 'ĐMCL KA Hồng Ngự',
    brand: 'Điện máy Chợ Lớn',
    staff: [{ id: 'quynh-nhu', name: 'TRỊNH THỊ QUỲNH NHƯ' }],
  },
];

const DAY_LABELS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

function getMondayIso(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

function addDaysIso(isoDate, delta) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function fmtShortDay(isoDate) {
  return `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}`;
}

async function fetchCloudEntries() {
  const url = `${SUPABASE_URL}/rest/v1/schedules?week_key=eq.${encodeURIComponent(CLOUD_ROW_KEY)}&select=*`;
  const res = await fetch(url, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`Loi doc lich tu Supabase: HTTP ${res.status}`);
  }
  const rows = await res.json();
  const row = rows?.[0] || {};
  return {
    entries: row.entries || {},
    cloudUpdatedAt: row.updated_at || null,
  };
}

function buildDaySummary(isoDate, entries) {
  const items = [];
  for (const store of STORES) {
    for (const emp of store.staff) {
      const key = `${store.id}|${emp.id}|${isoDate}`;
      const shift = String(entries[key] || '').trim();
      items.push({
        storeId: store.id,
        storeName: store.name,
        shortStore: store.shortName,
        staffId: emp.id,
        staffName: emp.name,
        shift: shift || 'Chưa điền',
      });
    }
  }
  return {
    date: isoDate,
    dateVN: formatDateVN(isoDate),
    workingCount: items.filter((i) => i.shift !== 'OFF' && i.shift !== 'Chưa điền').length,
    offCount: items.filter((i) => i.shift === 'OFF').length,
    emptyCount: items.filter((i) => i.shift === 'Chưa điền').length,
    items,
  };
}

function buildWeekBlock(mondayIso, entries) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const iso = addDaysIso(mondayIso, i);
    return { iso, label: DAY_LABELS[i], short: fmtShortDay(iso) };
  });
  let filledShifts = 0;
  let totalSlots = 0;

  const rows = [];
  for (const store of STORES) {
    for (const emp of store.staff) {
      const shifts = days.map((d) => {
        totalSlots++;
        const val = String(entries[`${store.id}|${emp.id}|${d.iso}`] || '').trim();
        if (val) filledShifts++;
        return { date: d.iso, shift: val };
      });
      rows.push({
        storeId: store.id,
        storeName: store.name,
        shortStore: store.shortName,
        brand: store.brand,
        staffId: emp.id,
        staffName: emp.name,
        shifts,
        filledCount: shifts.filter((s) => s.shift).length,
        offCount: shifts.filter((s) => s.shift === 'OFF').length,
      });
    }
  }

  return {
    monday: mondayIso,
    sunday: days[6].iso,
    label: `${fmtShortDay(mondayIso)} – ${fmtShortDay(days[6].iso)}`,
    days,
    filledShifts,
    totalSlots,
    rows,
  };
}

async function main() {
  console.log('[Agent 7] Dang dong bo lich chi tiet tu oppo-lich-doi-ngu.netlify.app (Supabase)...');
  const { entries, cloudUpdatedAt } = await fetchCloudEntries();

  const todayIso = getVietnamDate(0);
  const tomorrowIso = getVietnamDate(1);
  const currentMonday = getMondayIso(todayIso);

  // Gom tat ca cac tuan co du lieu + tuan hien tai + tuan sau
  const weekSet = new Set([
    addDaysIso(currentMonday, -7),
    currentMonday,
    addDaysIso(currentMonday, 7),
  ]);
  for (const key of Object.keys(entries)) {
    const parts = key.split('|');
    if (parts.length === 3 && /^\d{4}-\d{2}-\d{2}$/.test(parts[2])) {
      weekSet.add(getMondayIso(parts[2]));
    }
  }

  const weeks = Array.from(weekSet)
    .sort()
    .map((mon) => buildWeekBlock(mon, entries));

  const today = buildDaySummary(todayIso, entries);
  const tomorrow = buildDaySummary(tomorrowIso, entries);
  const updatedAt = getVietnamTimestamp();

  const payload = {
    agent: 'Agent Lịch Đội Ngũ',
    sourceUrl: SOURCE_URL,
    updatedAt,
    updatedAtIso: new Date().toISOString(),
    cloudUpdatedAt,
    todayIso,
    currentMonday,
    stores: STORES,
    totalEntries: Object.keys(entries).length,
    entries,
    today,
    tomorrow,
    weeks,
  };

  saveDashboardJson('lich-doi-ngu.json', payload);
  console.log(
    `[Agent 7] XONG! Dong bo ${Object.keys(entries).length} ca (${weeks.length} tuan) · Hom nay (${today.dateVN}): ${today.workingCount} di lam, ${today.offCount} OFF, ${today.emptyCount} chua dien.`
  );

  if (shouldSendTelegram()) {
    const lines = [
      `📅 <b>LỊCH ĐỘI NGŨ HÔM NAY (${escapeHtml(today.dateVN)})</b>`,
      `🟢 Đi làm: <b>${today.workingCount}</b> · 🔴 OFF: <b>${today.offCount}</b> · ⚪ Chưa điền: <b>${today.emptyCount}</b>`,
      '',
      ...today.items.map((i) => `• <b>${escapeHtml(i.staffName)}</b> (${escapeHtml(i.shortStore)}): <b>${escapeHtml(i.shift)}</b>`),
    ];
    await sendTelegramMessage(lines.join('\n'));
  }
}

main().catch((err) => {
  console.error('[Agent 7] Loi nghiem trong:', err);
  process.exit(1);
});
