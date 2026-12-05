function getOrCreateSheet(ss, name) {
  let s = ss.getSheetByName(name) || ss.insertSheet(name);
  s.clearContents();
  return s;
}

function styleHeader(sheet, cols, color) {
  sheet.getRange(1, 1, 1, cols).setBackground(color).setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center');
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, cols);
}

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const t = d.updatedAt || new Date().toLocaleString('vi-VN');

    const s1 = getOrCreateSheet(ss, 'Tổng Hợp Tháng (MTD)');
    const r1 = [['Hãng', 'Số lượng (Máy)', 'Thị phần SL', 'Doanh thu (tr)', 'Thị phần DT', 'Giai đoạn', 'Cập nhật lúc']];
    (d.mtd?.brands || []).forEach(b => r1.push([b.brand, b.qty, b.qtyShare, b.revTr, b.revShare, d.periodLabel, t]));
    r1.push(['IOT (X2/X4)', d.mtd?.totalIotQty || 0, '', d.mtd?.totalIotRevTr || 0, '', d.periodLabel, t]);
    r1.push(['TỔNG TOÀN HÃNG (ĐT)', d.mtd?.totalPhoneQty || 0, '100%', d.mtd?.totalPhoneRevTr || 0, '100%', d.periodLabel, t]);
    s1.getRange(1, 1, r1.length, 7).setValues(r1);
    styleHeader(s1, 7, '#0C6B3E');
    s1.getRange(r1.length, 1, 1, 7).setBackground('#E6F4EA').setFontWeight('bold');

    const s2 = getOrCreateSheet(ss, 'Phân Khúc 10-20 Triệu');
    const r2 = [['Hãng / Model', 'Số lượng (Máy)', 'Thị phần SL (10-20tr)', 'Doanh thu (tr)', 'Thị phần DT', 'Ghi chú']];
    (d.seg1020?.brands || []).forEach(b => r2.push([b.brand, b.qty, b.qtyShare, b.revTr, b.revShare, 'Toàn phân khúc 10-20tr']));
    r2.push(['TỔNG PHÂN KHÚC 10-20TR', d.seg1020?.totalQty || 0, '100%', d.seg1020?.totalRevTr || 0, '100%', d.periodLabel]);
    r2.push(['--- CHI TIẾT OPPO 10-20TR ---', '', '', '', '', '']);
    const ob = d.seg1020?.oppoBreakdown || {};
    r2.push(['OPPO A7 Pro', ob.a7Pro?.qty || 0, '', ob.a7Pro?.revTr || 0, '', 'Model chủ lực']);
    r2.push(['OPPO Reno 16', ob.reno16?.qty || 0, '', ob.reno16?.revTr || 0, '', 'Model chủ lực']);
    r2.push(['OPPO khác (10-20tr)', ob.otherOppo?.qty || 0, '', ob.otherOppo?.revTr || 0, '', '']);
    s2.getRange(1, 1, r2.length, 6).setValues(r2);
    styleHeader(s2, 6, '#1D4ED8');

    const s3 = getOrCreateSheet(ss, 'Data Team Đã Báo');
    const r3 = [['Ngày', 'Shop', 'Kênh · Nhóm', 'Người Báo', 'Hãng/IOT', 'Model', 'SL', 'Đơn giá (tr)', 'DT Quy đổi (tr)', 'Phân khúc']];
    (d.rows || []).forEach(x => r3.push([x.date, x.shop, x.channelGroup, x.reporter, x.brand, x.model, x.qty, x.unitPriceTr, x.revenueTr, x.segment]));
    s3.getRange(1, 1, r3.length, 10).setValues(r3);
    styleHeader(s3, 10, '#7C3AED');

    return ContentService.createTextOutput(JSON.stringify({ ok: true, rows: (d.rows || []).length })).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) })).setMimeType(ContentService.MimeType.JSON);
  }
}

function doGet() {
  return ContentService.createTextOutput('Agent Bao Cao Tong Webhook OK');
}
