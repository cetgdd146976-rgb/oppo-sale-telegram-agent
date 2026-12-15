/**
 * GOOGLE APPS SCRIPT — FILE "BÁO CÁO TIKTOK"
 * Tự động tạo bảng "Danh Sách & Target Tuần" (có Target chung & Target Tuần 1..5 cho từng nhân viên)
 * và nhận kết quả từ Agent TikTok đổ ra tab "Kết Quả Quét TikTok" + cập nhật trực tiếp cột tiến độ!
 */

const INPUT_SHEET = 'Danh Sách & Target Tuần';
const OUTPUT_SHEET = 'Kết Quả Quét TikTok';

function ensureInputTemplate(ss) {
  let s = ss.getSheetByName(INPUT_SHEET);
  if (!s) {
    s = ss.insertSheet(INPUT_SHEET, 0);
  }
  if (s.getLastRow() === 0) {
    // Khung cau hinh tuan hien tai o dong 1-2
    s.getRange('A1:H1').setValues([[
      'TUẦN ĐANG TÍNH (1-5 hoặc Tự động):', 'Tự động',
      'TỪ NGÀY (YYYY-MM-DD):', '',
      'ĐẾN NGÀY (YYYY-MM-DD):', '',
      'TARGET MẶC ĐỊNH TUẦN:', 3
    ]]);
    s.getRange('A1:H1').setBackground('#FEF3C7').setFontWeight('bold');
    s.getRange('B1').setBackground('#FDE68A').setHorizontalAlignment('center');
    s.getRange('H1').setBackground('#FDE68A').setHorizontalAlignment('center');

    s.getRange('A2:H2').setValues([[
      'Hướng dẫn: Để Từ ngày / Đến ngày trống = Agent tự lấy Thứ 2 → Chủ Nhật tuần hiện tại. Điền Target riêng từng tuần ở cột E..I bên dưới (để trống sẽ lấy ô H1).',
      '', '', '', '', '', '', ''
    ]]);
    s.getRange('A2:H2').merge().setFontStyle('italic').setFontColor('#475569');

    // Dong tieu de danh sach nhan vien (dong 4)
    const headers = [
      'STT', 'Tên nhân viên', 'Shop / Siêu thị', 'Link kênh TikTok (hoặc @username)',
      'Target Tuần 1', 'Target Tuần 2', 'Target Tuần 3', 'Target Tuần 4', 'Target Tuần 5',
      'Đã đăng (Tuần này)', 'Đăng ngày mấy', 'Còn thiếu', 'Trạng thái'
    ];
    s.getRange(4, 1, 1, headers.length).setValues([headers]);
    s.getRange(4, 1, 1, headers.length)
      .setBackground('#0F172A')
      .setFontColor('#FFFFFF')
      .setFontWeight('bold')
      .setHorizontalAlignment('center');
    s.setFrozenRows(4);
    s.autoResizeColumns(1, headers.length);
  }
  return s;
}

function normDate(val) {
  if (!val) return '';
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val)) {
    return Utilities.formatDate(val, 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd');
  }
  return String(val).trim();
}

function readConfigAndStaff(ss) {
  const inputSheet = ensureInputTemplate(ss);
  const cfgRow = inputSheet.getRange('A1:H1').getValues()[0];
  const config = {
    activeWeek: String(cfgRow[1] || 'Tự động').trim(),
    fromDate: normDate(cfgRow[3]),
    toDate: normDate(cfgRow[5]),
    defaultTarget: Number(cfgRow[7] || 3) || 3,
  };

  const staff = [];
  const lastRow = inputSheet.getLastRow();
  if (lastRow >= 5) {
    const vals = inputSheet.getRange(5, 1, lastRow - 4, 9).getValues();
    for (let i = 0; i < vals.length; i++) {
      const r = vals[i];
      const name = String(r[1] || '').trim();
      const link = String(r[3] || '').trim();
      if (!name && !link) continue;
      staff.push({
        rowNumber: i + 5,
        sheetName: INPUT_SHEET,
        stt: r[0] || (staff.length + 1),
        name: name || link,
        shop: String(r[2] || '').trim(),
        tiktokUrl: link,
        weekTargets: {
          1: r[4] !== '' ? Number(r[4]) : null,
          2: r[5] !== '' ? Number(r[5]) : null,
          3: r[6] !== '' ? Number(r[6]) : null,
          4: r[7] !== '' ? Number(r[7]) : null,
          5: r[8] !== '' ? Number(r[8]) : null,
        },
      });
    }
  }

  // Neu nguoi dung da dien san danh sach o tab khac (vd "Trang tính1" / "Sheet1"), tu dong doc luon!
  if (staff.length === 0) {
    const sheets = ss.getSheets();
    for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
      const sh = sheets[sIdx];
      if (sh.getName() === INPUT_SHEET || sh.getName() === OUTPUT_SHEET) continue;
      const lr = sh.getLastRow(), lc = Math.min(sh.getLastColumn(), 12);
      if (lr < 1 || lc < 1) continue;
      const rows = sh.getRange(1, 1, lr, lc).getValues();
      for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const row = rows[rIdx].map(function (c) { return String(c || '').trim(); });
        const linkCell = row.find(function (c) {
          return /(?:vt\.|vm\.|www\.|m\.)?tiktok\.com\/[^\s]+|^@[a-zA-Z0-9._-]{2,}$/i.test(c);
        });
        if (!linkCell) continue;
        const nonEmpty = row.filter(function (c) { return c && c !== linkCell && !/^\d+$/.test(c); });
        staff.push({
          rowNumber: rIdx + 1,
          sheetName: sh.getName(),
          stt: staff.length + 1,
          name: nonEmpty[0] || linkCell,
          shop: nonEmpty[1] || '',
          tiktokUrl: linkCell,
          weekTargets: {},
        });
      }
    }
  }

  return { config: config, staff: staff };
}

function doGet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const payload = readConfigAndStaff(ss);
  return ContentService.createTextOutput(JSON.stringify({ ok: true, config: payload.config, staff: payload.staff }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const inputSheet = ensureInputTemplate(ss);
    const results = d.results || [];
    const updatedAt = d.updatedAt || new Date().toLocaleString('vi-VN');

    // 1. Ghi sang tab "Kết Quả Quét TikTok" theo tháng (20 video/tháng) + mục Tổng video
    const monthTarget = Number(d.monthTarget || 20) || 20;
    const yearMonth = d.yearMonth || '';
    let outSheet = ss.getSheetByName(OUTPUT_SHEET) || ss.insertSheet(OUTPUT_SHEET);
    outSheet.clearContents();

    const headers = [
      'STT', 'Tên nhân viên', 'Kênh TikTok', 'Tháng',
      'Target Tháng', 'Đã đăng (Tháng)', 'Còn thiếu (Tháng)',
      'Đăng ngày mấy (Tháng)', 'Tuần này', 'Tổng Video (#oppodongthap)', 'Trạng thái'
    ];
    for (var vIdx = 1; vIdx <= monthTarget; vIdx++) {
      headers.push('LINK VIDEO ' + vIdx);
    }
    headers.push('Cập nhật lúc');

    const outRows = [headers];
    var sumMonth = 0, sumMissing = 0, sumWeek = 0, sumAll = 0;

    results.forEach(function (r, idx) {
      const mCount = Number(r.monthCount || 0);
      const mMiss = r.monthMissing !== undefined ? Number(r.monthMissing) : Math.max(0, monthTarget - mCount);
      const wCount = Number(r.weeklyCount || 0);
      const allCount = Number(r.totalMatchedRecent || 0);
      sumMonth += mCount;
      sumMissing += mMiss;
      sumWeek += wCount;
      sumAll += allCount;

      const row = [
        idx + 1,
        r.name,
        r.username ? '@' + r.username : r.tiktokUrl,
        yearMonth,
        monthTarget,
        mCount,
        mMiss > 0 ? 'Thiếu ' + mMiss + ' video' : 'Đủ 20/20',
        r.monthDatesText || 'Chưa đăng',
        wCount + '/' + (r.target || 5),
        allCount,
        r.statusText,
      ];
      const links = r.monthVideoLinks || [];
      for (var k = 0; k < monthTarget; k++) {
        row.push(links[k] || '');
      }
      row.push(updatedAt);
      outRows.push(row);

      // Cap nhat nguoc cot J..M tren tab "Danh Sách & Target Tuần" neu dong do nam tren tab nay
      if (r.sheetName === INPUT_SHEET && r.rowNumber >= 5) {
        inputSheet.getRange(r.rowNumber, 10, 1, 4).setValues([[
          mCount + '/' + monthTarget,
          r.monthDatesText || 'Chưa đăng',
          mMiss > 0 ? 'Thiếu ' + mMiss : 'Đủ 20',
          r.statusText,
        ]]);
      }
    });

    // Dong TONG VIDEO toan team o cuoi bang
    const totalRow = [
      '', 'TỔNG CỘNG TEAM (' + results.length + ' NV)', '', yearMonth,
      results.length * monthTarget, sumMonth, 'Thiếu ' + sumMissing + ' video',
      '', sumWeek, sumAll, 'TỔNG VIDEO'
    ];
    for (var tIdx = 0; tIdx < monthTarget; tIdx++) totalRow.push('');
    totalRow.push(updatedAt);
    outRows.push(totalRow);

    outSheet.getRange(1, 1, outRows.length, outRows[0].length).setValues(outRows);
    outSheet.getRange(1, 1, 1, outRows[0].length)
      .setBackground('#059669')
      .setFontColor('#FFFFFF')
      .setFontWeight('bold')
      .setHorizontalAlignment('center');
    outSheet.getRange(outRows.length, 1, 1, outRows[0].length)
      .setBackground('#FEF3C7')
      .setFontWeight('bold');
    outSheet.setFrozenRows(1);
    outSheet.autoResizeColumns(1, 11);

    return ContentService.createTextOutput(JSON.stringify({ ok: true, updated: results.length }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
