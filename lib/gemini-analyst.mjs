import { GoogleGenAI } from '@google/genai';

function getAI() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({ apiKey });
}

const DEFAULT_MODEL = () => process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

export async function generateMorningAnalysis(data) {
  const ai = getAI();
  if (!ai) return '';

  const prompt = `Bạn là trợ lý quản lý kinh doanh OPPO Đồng Tháp (vai trò SALE).
Dưới đây là dữ liệu thực tế lấy từ dashboard ngày ${data.targetDate}:
${JSON.stringify(
  {
    kpiCards: data.ketQua?.kpiCards,
    teamTotals: data.ketQua?.teamTotals,
    revenueShareByBrand: data.ketQua?.revenueShareByBrand,
    soShareByBrand: data.ketQua?.soShareByBrand,
    weakShops: data.ketQua?.weakShops,
    baoSo: data.baoSo,
  },
  null,
  2
)}

Hãy viết phần ĐÁNH GIÁ NGẮN GỌN (tối đa 6 gạch đầu dòng, tiếng Việt tự nhiên, sắc bén, KHÔNG bịa thêm số liệu ngoài JSON):
1. Đánh giá vị thế của OPPO so với các hãng đối thủ (Samsung, Apple, Xiaomi, vivo, Realme...) về cả Doanh thu và Số lượng bán (S.O).
2. Chỉ rõ đối thủ nào đang bám sát hoặc vượt OPPO.
3. Nêu ngắn gọn 1-2 hành động ưu tiên sáng nay (nhắc ai báo số, tập trung đẩy shop nào).
Không dùng markdown phức tạp (chỉ dùng dấu gạch đầu dòng "• " và văn bản thuần).`;

  try {
    const res = await ai.models.generateContent({
      model: DEFAULT_MODEL(),
      contents: prompt,
    });
    return (res.text || '').trim();
  } catch (err) {
    console.error('[Gemini] Loi phan tich sang:', err.message);
    return '';
  }
}

export async function generateEveningAnalysis(data) {
  const ai = getAI();
  if (!ai) return '';

  const prompt = `Bạn là trợ lý quản lý kinh doanh OPPO Đồng Tháp (vai trò SALE).
Dưới đây là số liệu doanh thu và số lượng bán (S.O) tất cả các hãng ngày ${data.targetDate}:
${JSON.stringify(
  {
    kpiCards: data.ketQua?.kpiCards,
    teamTotals: data.ketQua?.teamTotals,
    revenueShareByBrand: data.ketQua?.revenueShareByBrand,
    soShareByBrand: data.ketQua?.soShareByBrand,
  },
  null,
  2
)}

Hãy viết 3-4 gạch đầu dòng TÓM TẮT NHANH cuối ngày (20h tối, tiếng Việt ngắn gọn, KHÔNG bịa số):
- Điểm nổi bật về doanh thu & S.O của OPPO hôm nay.
- Hãng dẫn đầu hoặc cạnh tranh sát nhất trong ngày.
- Gợi ý 1 việc cần chú ý cho ngày mai.
Chỉ dùng dấu gạch đầu dòng "• " và văn bản thuần.`;

  try {
    const res = await ai.models.generateContent({
      model: DEFAULT_MODEL(),
      contents: prompt,
    });
    return (res.text || '').trim();
  } catch (err) {
    console.error('[Gemini] Loi phan tich toi:', err.message);
    return '';
  }
}

export async function answerTelegramChat({ userMessage, recentReports, openNotes, chatHistory }) {
  const ai = getAI();
  if (!ai) {
    return '⚠️ Chưa cấu hình GEMINI_API_KEY nên mình chưa thể trả lời câu hỏi tự do. Bạn dùng các lệnh /sang, /toi, /tuan, /capnhat, /note nhé!';
  }

  const contextPayload = {
    recentReports: (recentReports || []).slice(0, 10).map((r) => ({
      date: r.report_date,
      type: r.report_type,
      teamTotals: r.raw_data?.ketQua?.teamTotals,
      revenueShareByBrand: r.raw_data?.ketQua?.revenueShareByBrand,
      soShareByBrand: r.raw_data?.ketQua?.soShareByBrand,
      baoSo: r.raw_data?.baoSo,
      weakShopsCount: r.raw_data?.ketQua?.weakShops?.length || 0,
    })),
    openNotes: (openNotes || []).map((n) => ({
      createdAt: n.created_at,
      content: n.content,
    })),
  };

  const historyText = (chatHistory || [])
    .map((m) => `${m.role === 'user' ? 'Sếp' : 'Agent'}: ${m.message}`)
    .join('\n');

  const prompt = `Bạn là trợ lý AI công việc riêng của anh Thái (SALE — OPPO Đồng Tháp) trên Telegram.
Phong cách: thân thiện, gọn gàng, thực tế, trả lời thẳng vào trọng tâm bằng tiếng Việt.
Nguyên tắc: CHỈ dùng số liệu có thật trong dữ liệu dưới đây, không bao giờ tự bịa số. Nếu thiếu dữ liệu mới nhất, hãy gợi ý anh gõ /capnhat để lấy số trực tiếp từ dashboard.

Dữ liệu báo cáo & ghi chú gần nhất từ hệ thống:
${JSON.stringify(contextPayload, null, 2)}

Lịch sử trò chuyện gần đây:
${historyText || '(Chưa có)'}

Tin nhắn mới của anh:
"${userMessage}"

Hãy trả lời ngắn gọn, rõ ràng (không dùng bảng markdown phức tạp vì Telegram hiển thị xấu; dùng gạch đầu dòng "• " gọn gàng).`;

  const res = await ai.models.generateContent({
    model: DEFAULT_MODEL(),
    contents: prompt,
  });
  return (res.text || 'Mình đã nhận tin nhắn, bạn thử hỏi cụ thể hơn nhé!').trim();
}
