/**
 * GOOGLE APPS SCRIPT — FILE "Data tháng 12" (CẤU TRÚC MỚI: GHI NỐI TIẾP, KHÔNG BAO GIỜ XÓA DỮ LIỆU CŨ)
 *
 * Nguyên tắc hoạt động:
 * 1. Tab "Data Team Đã Báo" là KHO GỐC VĨNH VIỄN: chỉ ghi nối tiếp (append) dòng mới ở cuối bảng, KHÔNG BAO GIỜ clearContents().
 * 2. Chống trùng thông minh theo từng ngày: nếu chạy nhiều lần trong ngày, chỉ nối thêm những dòng báo số mới phát sinh, không bị nhân đôi.
 * 3. Sau khi nối tiếp xong, trả toàn bộ dữ liệu trong "Data Team Đã Báo" về cho Agent để Agent lập báo cáo trực tiếp từ Sheet này!
 */

const DATA_SHEET_NAME = 'Data Team Đã Báo';
const HEADERS = ['Ngày', 'Shop', 'Kênh · Nhóm', 'Người Báo', 'Hãng/IOT', 'Model', 'SL', 'Đơn giá (tr)', 'DT Quy đổi (tr)', 'Phân khúc'];

function ensureDataSheet(ss) {
  let s = ss.getSheetByName(DATA_SHEET_NAME);
  if (!s) {
    s = ss.insertSheet(DATA_SHEET_NAME);
  }
  if (s.getLastRow() === 0) {
    s.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    s.getRange(1, 1, 1, HEADERS.length).setBackground('#7C3AED').setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center');
    s.setFrozenRows(1);
  }
  return s;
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

function replaceSummarySheet(ss, name, rows, color) {
  let s = ss.getSheetByName(name) || ss.insertSheet(name);
  s.clearContents();
  s.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  s.getRange(1, 1, 1, rows[0].length).setBackground(color).setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center');
  s.setFrozenRows(1);
  s.autoResizeColumns(1, rows[0].length);
}

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const dataSheet = ensureDataSheet(ss);

    // BUOC 1: GHI NOI TIEP DONG MOI VAO "Data Team Đã Báo" (KHONG XOA DONG CU!)
    if (d.action === 'append_and_read' || Array.isArray(d.incomingRows)) {
      const existing = readAllStoredRows(dataSheet);
      const existingSigCounts = {};
      existing.forEach(function (r) {
        const sig = makeSig(r);
        existingSigCounts[sig] = (existingSigCounts[sig] || 0) + 1;
      });

      const incoming = d.incomingRows || [];
      const seenIncomingCounts = {};
      const toAppend = [];

      incoming.forEach(function (r) {
        const sig = makeSig(r);
        seenIncomingCounts[sig] = (seenIncomingCounts[sig] || 0) + 1;
        // Chi noi tiep neu so lan xuat hien vuot qua so ban ghi da co trong Sheet (giu dung truong hop 1 PG ban 2 may giong het nhau, nhung khong bi nhan doi khi chay lai!)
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
          appended: toAppend.length,
          totalStored: allStored.length,
          allRows: allStored,
        })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // BUOC 2: CAP NHAT 2 TAB BAO CAO TOM TAT TU CHINH DU LIEU DA LUU TRONG SHEET
    if (d.action === 'write_summary') {
      const t = d.updatedAt || new Date().toLocaleString('vi-VN');
      const r1 = [['Hãng', 'Số lượng (Máy)', 'Thị phần SL', 'Doanh thu (tr)', 'Thị phần DT', 'Giai đoạn', 'Cập nhật lúc']];
      (d.mtd?.brands || []).forEach(function (b) {
        r1.push([b.brand, b.qty, b.qtyShare, b.revTr, b.revShare, d.periodLabel, t]);
      });
      r1.push(['IOT (X2/X4)', d.mtd?.totalIotQty || 0, '', d.mtd?.totalIotRevTr || 0, '', d.periodLabel, t]);
      r1.push(['TỔNG TOÀN HÃNG (ĐT)', d.mtd?.totalPhoneQty || 0, '100%', d.mtd?.totalPhoneRevTr || 0, '100%', d.periodLabel, t]);
      replaceSummarySheet(ss, 'Tổng Hợp Tháng (MTD)', r1, '#0C6B3E');

      const r2 = [['Hãng / Model', 'Số lượng (Máy)', 'Thị phần SL (10-20tr)', 'Doanh thu (tr)', 'Thị phần DT', 'Ghi chú']];
      (d.seg1020?.brands || []).forEach(function (b) {
        r2.push([b.brand, b.qty, b.qtyShare, b.revTr, b.revShare, 'Phân khúc 10-20tr']);
      });
      r2.push(['TỔNG PHÂN KHÚC 10-20TR', d.seg1020?.totalQty || 0, '100%', d.seg1020?.totalRevTr || 0, '100%', d.periodLabel]);
      r2.push(['--- SỐ MÁY CHỦ LỰC OPPO (TOÀN THÁNG) ---', '', '', '', '', '']);
      const hm = d.heroModels || {};
      r2.push(['OPPO Reno 16 (Toàn tháng)', hm.reno16?.qty || 0, '', hm.reno16?.revTr || 0, '', 'Lũy kế Data tháng 12']);
      r2.push(['OPPO A7 Pro (Toàn tháng)', hm.a7Pro?.qty || 0, '', hm.a7Pro?.revTr || 0, '', 'Lũy kế Data tháng 12']);
      replaceSummarySheet(ss, 'Phân Khúc 10-20 Triệu', r2, '#1D4ED8');

      return ContentService.createTextOutput(JSON.stringify({ ok: true, summaryUpdated: true })).setMimeType(
        ContentService.MimeType.JSON
      );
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

function doGet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const dataSheet = ensureDataSheet(ss);
  const allStored = readAllStoredRows(dataSheet);
  return ContentService.createTextOutput(
    JSON.stringify({ ok: true, totalStored: allStored.length, allRows: allStored })
  ).setMimeType(ContentService.MimeType.JSON);
}
