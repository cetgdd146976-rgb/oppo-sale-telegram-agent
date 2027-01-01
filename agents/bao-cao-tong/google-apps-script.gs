/**
 * GOOGLE APPS SCRIPT — KHO DATA BÁO SỐ THEO TỪNG THÁNG (TỰ TẠO TAB THÁNG MỚI, KHÔNG BAO GIỜ XÓA THÁNG CŨ)
 *
 * Nguyên tắc hoạt động:
 * 1. Mỗi tháng (YYYY-MM, VD: 2026-12 -> T12-2026, 2027-01 -> T01-2027) tự động tạo bộ 3 sheet riêng biệt:
 *    - "Data T01-2027"      : Kho gốc ghi nối tiếp (append-only), KHÔNG BAO GIỜ xóa dòng cũ.
 *    - "Tổng Hợp T01-2027"  : Bảng tổng hợp lũy kế riêng của tháng đó.
 *    - "10-20tr T01-2027"   : Bảng phân khúc 10-20tr & model chủ lực riêng của tháng đó.
 * 2. Khi sang tháng mới (02/2027, 03/2027...), tự động tạo sheet mới ("Data T02-2027"...), GIỮ NGUYÊN 100% các sheet tháng cũ!
 */

const HEADERS = ['Ngày', 'Shop', 'Kênh · Nhóm', 'Người Báo', 'Hãng/IOT', 'Model', 'SL', 'Đơn giá (tr)', 'DT Quy đổi (tr)', 'Phân khúc'];

function currentVietnamYearMonth() {
  return Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM');
}

function toMonthTag(yearMonth) {
  const ym = /^\d{4}-\d{2}$/.test(String(yearMonth || '').trim())
    ? String(yearMonth).trim()
    : currentVietnamYearMonth();
  const parts = ym.split('-');
  return 'T' + parts[1] + '-' + parts[0]; // VD: T12-2026, T01-2027
}

function ensureMonthDataSheet(ss, yearMonth) {
  const tag = toMonthTag(yearMonth);
  const sheetName = 'Data ' + tag;
  let s = ss.getSheetByName(sheetName);
  if (!s) {
    s = ss.insertSheet(sheetName, 0);
  }
  if (s.getLastRow() === 0) {
    s.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    s.getRange(1, 1, 1, HEADERS.length)
      .setBackground('#7C3AED')
      .setFontColor('#FFFFFF')
      .setFontWeight('bold')
      .setHorizontalAlignment('center');
    s.setFrozenRows(1);
  }
  return { sheet: s, tag: tag, sheetName: sheetName };
}

function normDateStr(val) {
  if (!val) return '';
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val)) {
    return Utilities.formatDate(val, 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd');
  }
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return s;
}

function makeSig(r) {
  return [
    normDateStr(r.date),
    String(r.shop || '').trim().toLowerCase(),
    String(r.reporter || '').trim().toLowerCase(),
    String(r.brand || '').trim().toLowerCase(),
    String(r.model || '').trim().toLowerCase(),
    Number(r.qty || 0),
    Number(Number(r.revenueTr || 0).toFixed(2)),
  ].join('|');
}

function readAllStoredRows(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const vals = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  const out = [];
  for (let i = 0; i < vals.length; i++) {
    const row = vals[i];
    const dateStr = normDateStr(row[0]);
    if (!dateStr) continue;
    out.push({
      date: dateStr,
      shop: String(row[1] || ''),
      channelGroup: String(row[2] || ''),
      reporter: String(row[3] || ''),
      brand: String(row[4] || ''),
      model: String(row[5] || ''),
      qty: Number(row[6] || 0),
      unitPriceTr: Number(row[7] || 0),
      revenueTr: Number(row[8] || 0),
      segment: String(row[9] || ''),
    });
  }
  return out;
}

function writeMonthSummaryTab(ss, tabName, rows, color) {
  let s = ss.getSheetByName(tabName);
  if (!s) {
    s = ss.insertSheet(tabName, 0);
  } else {
    s.clearContents();
  }
  s.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  s.getRange(1, 1, 1, rows[0].length)
    .setBackground(color)
    .setFontColor('#FFFFFF')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');
  s.setFrozenRows(1);
  s.autoResizeColumns(1, rows[0].length);
}

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const ym = d.yearMonth || (d.incomingRows && d.incomingRows[0] && normDateStr(d.incomingRows[0].date).slice(0, 7)) || currentVietnamYearMonth();
    const info = ensureMonthDataSheet(ss, ym);
    const dataSheet = info.sheet;
    const tag = info.tag;

    // BUOC 1: GHI NOI TIEP DONG MOI VAO "Data TMM-YYYY" CUA DUNG THANG DO (KHONG DUNG CHAM THANG CU!)
    if (d.action === 'append_and_read' || Array.isArray(d.incomingRows)) {
      const existing = readAllStoredRows(dataSheet);
      const existingSigCounts = {};
      existing.forEach(function (r) {
        const sig = makeSig(r);
        existingSigCounts[sig] = (existingSigCounts[sig] || 0) + 1;
      });

      const incoming = (d.incomingRows || []).filter(function (r) {
        const dt = normDateStr(r.date);
        return !dt || dt.indexOf(ym) === 0;
      });
      const seenIncomingCounts = {};
      const toAppend = [];

      incoming.forEach(function (r) {
        const sig = makeSig(r);
        seenIncomingCounts[sig] = (seenIncomingCounts[sig] || 0) + 1;
        if (seenIncomingCounts[sig] > (existingSigCounts[sig] || 0)) {
          toAppend.push([
            normDateStr(r.date),
            r.shop || '',
            r.channelGroup || '',
            r.reporter || '',
            r.brand || '',
            r.model || '',
            Number(r.qty || 0),
            Number(r.unitPriceTr || 0),
            Number(r.revenueTr || 0),
            r.segment || '',
          ]);
        }
      });

      if (toAppend.length > 0) {
        const startRow = dataSheet.getLastRow() + 1;
        dataSheet.getRange(startRow, 1, toAppend.length, HEADERS.length).setValues(toAppend);
      }

      const allStored = readAllStoredRows(dataSheet);
      return ContentService.createTextOutput(
        JSON.stringify({
          ok: true,
          multiMonth: true,
          yearMonth: ym,
          sheetTag: tag,
          appended: toAppend.length,
          totalStored: allStored.length,
          allRows: allStored,
        })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // BUOC 2: GHI 2 TAB TOM TAT RIENG CUA THANG DO ("Tổng Hợp TMM-YYYY" & "10-20tr TMM-YYYY")
    if (d.action === 'write_summary') {
      const t = d.updatedAt || new Date().toLocaleString('vi-VN');
      const r1 = [['Hãng', 'Số lượng (Máy)', 'Thị phần SL', 'Doanh thu (tr)', 'Thị phần DT', 'Giai đoạn', 'Cập nhật lúc']];
      (d.mtd?.brands || []).forEach(function (b) {
        r1.push([b.brand, b.qty, b.qtyShare, b.revTr, b.revShare, d.periodLabel, t]);
      });
      r1.push(['IOT (X2/X4)', d.mtd?.totalIotQty || 0, '', d.mtd?.totalIotRevTr || 0, '', d.periodLabel, t]);
      r1.push(['TỔNG TOÀN HÃNG (ĐT)', d.mtd?.totalPhoneQty || 0, '100%', d.mtd?.totalPhoneRevTr || 0, '100%', d.periodLabel, t]);
      writeMonthSummaryTab(ss, 'Tổng Hợp ' + tag, r1, '#0C6B3E');

      const r2 = [['Hãng / Model', 'Số lượng (Máy)', 'Thị phần SL (10-20tr)', 'Doanh thu (tr)', 'Thị phần DT', 'Ghi chú']];
      (d.seg1020?.brands || []).forEach(function (b) {
        r2.push([b.brand, b.qty, b.qtyShare, b.revTr, b.revShare, 'Phân khúc 10-20tr']);
      });
      r2.push(['TỔNG PHÂN KHÚC 10-20TR', d.seg1020?.totalQty || 0, '100%', d.seg1020?.totalRevTr || 0, '100%', d.periodLabel]);
      r2.push(['--- SỐ MÁY CHỦ LỰC OPPO (' + tag + ') ---', '', '', '', '', '']);
      const hm = d.heroModels || {};
      r2.push(['OPPO Reno 16 (Toàn tháng)', hm.reno16?.qty || 0, '', hm.reno16?.revTr || 0, '', 'Lũy kế ' + tag]);
      r2.push(['OPPO A7 Pro (Toàn tháng)', hm.a7Pro?.qty || 0, '', hm.a7Pro?.revTr || 0, '', 'Lũy kế ' + tag]);
      writeMonthSummaryTab(ss, '10-20tr ' + tag, r2, '#1D4ED8');

      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, multiMonth: true, yearMonth: ym, sheetTag: tag, summaryUpdated: true })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Unknown action' })).setMimeType(
      ContentService.MimeType.JSON
    );
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) })).setMimeType(
      ContentService.MimeType.JSON
    );
  }
}

function doGet(e) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ym = (e && e.parameter && e.parameter.yearMonth) || currentVietnamYearMonth();
  const info = ensureMonthDataSheet(ss, ym);
  const allStored = readAllStoredRows(info.sheet);
  return ContentService.createTextOutput(
    JSON.stringify({
      ok: true,
      multiMonth: true,
      yearMonth: ym,
      sheetTag: info.tag,
      sheetName: info.sheetName,
      totalStored: allStored.length,
      allRows: allStored,
    })
  ).setMimeType(ContentService.MimeType.JSON);
}
