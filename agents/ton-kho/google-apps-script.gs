/**
 * ============================================================================
 * GOOGLE APPS SCRIPT — TỰ ĐỘNG ĐỔ SỐ LIỆU TỪ AGENT TỒN KHO VÀO GOOGLE SHEET
 * File Sheet: "tồn kho Ai đỗ ra."
 *
 * CÁCH CÀI ĐẶT (1 LẦN DUY NHẤT - 60 GIÂY):
 * 1. Mở Google Sheet "tồn kho Ai đỗ ra."
 * 2. Bấm menu: Tiện ích mở rộng (Extensions) -> Apps Script
 * 3. Xóa code mặc định, dán toàn bộ code này vào -> bấm Lưu (Ctrl/Cmd + S)
 * 4. Bấm nút "Triển khai" (Deploy) -> "Tạo bản triển khai mới" (New deployment)
 *    - Loại (Type): Ứng dụng web (Web app)
 *    - Thực thi dưới dạng (Execute as): Tôi (Me)
 *    - Người có quyền truy cập (Who has access): Bất kỳ ai (Anyone)
 * 5. Bấm Triển khai -> Cấp quyền -> Copy URL (https://script.google.com/macros/s/.../exec)
 * 6. Dán URL đó vào GitHub Secret: GOOGLE_SHEET_WEBHOOK_URL
 * ============================================================================
 */

const WEBHOOK_SECRET = ''; // Tùy chọn: đặt khớp với Secret GOOGLE_SHEET_WEBHOOK_SECRET nếu muốn

function getOrCreateSheet(ss, name) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  sheet.clearContents();
  return sheet;
}

function styleHeader(sheet, colCount, bgColor) {
  const headerRange = sheet.getRange(1, 1, 1, colCount);
  headerRange
    .setBackground(bgColor)
    .setFontColor('#FFFFFF')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, colCount);
}

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);

    if (WEBHOOK_SECRET && data.secret !== WEBHOOK_SECRET) {
      return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Unauthorized' })).setMimeType(
        ContentService.MimeType.JSON
      );
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const updatedAt = data.updatedAt || new Date().toLocaleString('vi-VN');

    // =========================================================
    // TAB 1: TỒN THEO SIÊU THỊ
    // =========================================================
    const s1 = getOrCreateSheet(ss, 'Tồn theo Siêu Thị');
    const rows1 = [
      [
        'Siêu thị (Store)',
        'Tỉnh',
        'Khu vực',
        'Hàng trên đường',
        'Tồn kho hiện tại',
        'Activated TB 7 ngày',
        'Số ngày bán dự kiến',
        'Cập nhật lúc',
      ],
    ];

    (data.stores || []).forEach(function (st) {
      rows1.push([
        st.storeName,
        st.province,
        st.area,
        st.inTransit,
        st.currentStock,
        st.avgActivated7d,
        st.estimatedDays,
        updatedAt,
      ]);
    });

    if (data.totals) {
      rows1.push([
        'TỔNG CỘNG (' + data.totals.storeCount + ' SIÊU THỊ)',
        '',
        '',
        data.totals.totalInTransit,
        data.totals.totalStock,
        data.totals.totalAvgActivated7d,
        '',
        updatedAt,
      ]);
    }

    s1.getRange(1, 1, rows1.length, 8).setValues(rows1);
    styleHeader(s1, 8, '#0C6B3E');
    if (rows1.length > 1) {
      s1.getRange(rows1.length, 1, 1, 8).setBackground('#E6F4EA').setFontWeight('bold');
    }

    // =========================================================
    // TAB 2: CHI TIẾT MODEL TỒN
    // =========================================================
    const s2 = getOrCreateSheet(ss, 'Chi tiết Model Tồn');
    const rows2 = [['Model', 'Tổng tồn (Máy)', 'Số siêu thị có hàng', 'Chi tiết theo màu', 'Cập nhật lúc']];

    (data.modelsInStock || []).forEach(function (m) {
      rows2.push([m.model, m.totalQty, m.storeCount, m.colorBreakdown, updatedAt]);
    });

    s2.getRange(1, 1, rows2.length, 5).setValues(rows2);
    styleHeader(s2, 5, '#1D4ED8');

    // =========================================================
    // TAB 3: MODEL ĐANG VỀ NHIỀU
    // =========================================================
    const s3 = getOrCreateSheet(ss, 'Model Đang Về Nhiều');
    const rows3 = [
      ['Model đang về', 'Số lượng trên đường', 'Số shop nhận', 'Chi tiết màu', 'Danh sách siêu thị nhận', 'Cập nhật lúc'],
    ];

    (data.modelsInTransit || []).forEach(function (m) {
      rows3.push([m.model, m.totalQty, m.storeCount, m.colorBreakdown, m.storesList, updatedAt]);
    });

    s3.getRange(1, 1, rows3.length, 6).setValues(rows3);
    styleHeader(s3, 6, '#B45309');

    // =========================================================
    // TAB 4: CHI TIẾT TỒN TỪNG SIÊU THỊ (MODEL - GB - MÀU - SL)
    // =========================================================
    const s4 = getOrCreateSheet(ss, 'Chi tiết Tồn từng Siêu Thị');
    const rows4 = [
      [
        'Siêu thị (Store)',
        'Model',
        'Dung lượng (GB)',
        'Màu sắc',
        'Tồn tại shop (Máy)',
        'Đang về (Máy)',
        'Tổng (Tồn + Về)',
        'Cập nhật lúc',
      ],
    ];
    var sumStock4 = 0;
    var sumTransit4 = 0;

    (data.storeModelDetails || []).forEach(function (r) {
      var sq = Number(r.stockQty || 0);
      var tq = Number(r.inTransitQty || 0);
      sumStock4 += sq;
      sumTransit4 += tq;
      rows4.push([
        r.storeName || '',
        r.model || r.fullModel || '',
        r.storage || '',
        r.color || '',
        sq,
        tq,
        sq + tq,
        updatedAt,
      ]);
    });

    if (rows4.length > 1) {
      rows4.push([
        'TỔNG CỘNG (' + (rows4.length - 1) + ' DÒNG CHI TIẾT)',
        '',
        '',
        '',
        sumStock4,
        sumTransit4,
        sumStock4 + sumTransit4,
        updatedAt,
      ]);
    }

    s4.getRange(1, 1, rows4.length, 8).setValues(rows4);
    styleHeader(s4, 8, '#6D28D9');
    if (rows4.length > 1) {
      s4.getRange(rows4.length, 1, 1, 8).setBackground('#F3E8FF').setFontWeight('bold');
    }

    return ContentService.createTextOutput(
      JSON.stringify({
        ok: true,
        stores: (data.stores || []).length,
        detailRows: (data.storeModelDetails || []).length,
        updatedAt: updatedAt,
      })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) })).setMimeType(
      ContentService.MimeType.JSON
    );
  }
}

function doGet() {
  return ContentService.createTextOutput('Agent Ton Kho Sheet Webhook is running!').setMimeType(
    ContentService.MimeType.TEXT
  );
}
