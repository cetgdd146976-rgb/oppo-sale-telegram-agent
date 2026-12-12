import fs from 'node:fs';
import path from 'node:path';

/**
 * Kho luu tru vinh vien du lieu bao so theo tung thang (data/monthly/YYYY-MM.json).
 *
 * Nguyen tac merge cuc ky an toan:
 * - Luu theo tung ngay: byDate["YYYY-MM-DD"] = [cac dong bao so cua ngay do]
 * - Neu 1 ngay D van con tren web app -> cap nhat byDate[D] bang danh sach moi nhat (khong trung dong, van giu du 2 may giong nhau cung ngay)
 * - Neu 1 ngay D da bi xoa khoi web app -> GIU NGUYEN 100% byDate[D] da luu truoc do, KHONG BAO GIO MAT!
 */

export function getArchivePath(yearMonth) {
  const dir = path.resolve('data/monthly');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${yearMonth}.json`);
}

export function loadMonthlyArchive(yearMonth) {
  const filePath = getArchivePath(yearMonth);
  if (!fs.existsSync(filePath)) {
    return {
      yearMonth,
      updatedAt: null,
      byDate: {},
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return {
      yearMonth,
      updatedAt: parsed.updatedAt || null,
      byDate: parsed.byDate && typeof parsed.byDate === 'object' ? parsed.byDate : {},
    };
  } catch (err) {
    console.warn(`[Archive] Loi doc ${filePath}, tao moi:`, err.message);
    return { yearMonth, updatedAt: null, byDate: {} };
  }
}

export function mergeAndSaveMonthlyArchive({ yearMonth, scrapedRows, startDate, endDate }) {
  const archive = loadMonthlyArchive(yearMonth);
  const byDate = { ...archive.byDate };

  // Gom cac dong moi quet duoc tu web app theo tung ngay
  const freshByDate = {};
  for (const r of scrapedRows || []) {
    if (!r.date || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) continue;
    if (!freshByDate[r.date]) freshByDate[r.date] = [];
    freshByDate[r.date].push(r);
  }

  // Cap nhat nhung ngay co mat tren web app; GIU NGUYEN cac ngay cu da bi web app xoa
  const newlyUpdatedDates = [];
  for (const [dateStr, rows] of Object.entries(freshByDate)) {
    if (rows.length > 0) {
      // Bao ve them: neu ngay cu trong kho co NHIEU dong hon han (vi du app xoa bot 1 nua ngay do),
      // van giu ban day du hon, tru phi ngay do la ngay gan nhat (endDate) dang bao bo sung!
      const existing = byDate[dateStr] || [];
      if (existing.length > rows.length && dateStr < endDate) {
        console.log(
          `[Archive] Giu ban cu day du hon cho ngay ${dateStr} (kho: ${existing.length} dong > app: ${rows.length} dong).`
        );
      } else {
        byDate[dateStr] = rows;
        newlyUpdatedDates.push(dateStr);
      }
    }
  }

  const saved = {
    yearMonth,
    updatedAt: new Date().toISOString(),
    savedDates: Object.keys(byDate).sort(),
    byDate,
  };

  const filePath = getArchivePath(yearMonth);
  fs.writeFileSync(filePath, JSON.stringify(saved, null, 2), 'utf8');
  console.log(
    `[Archive] Da luu kho vinh vien ${filePath}: ${saved.savedDates.length} ngay (${saved.savedDates.join(', ')})`
  );

  // Tra ve toan bo cac dong nam trong khoang [startDate .. endDate] sap xep theo ngay tang dan
  const mergedRows = [];
  for (const dateStr of saved.savedDates) {
    if (startDate && dateStr < startDate) continue;
    if (endDate && dateStr > endDate) continue;
    mergedRows.push(...(byDate[dateStr] || []));
  }

  return {
    filePath,
    savedDates: saved.savedDates.filter(
      (d) => (!startDate || d >= startDate) && (!endDate || d <= endDate)
    ),
    newlyUpdatedDates,
    rows: mergedRows,
  };
}
