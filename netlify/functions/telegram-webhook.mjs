import { escapeHtml, sendTelegramMessage } from '../../lib/telegram.mjs';
import {
  appendChatHistory,
  getLatestReport,
  getOpenWorkNotes,
  getRecentChatHistory,
  getRecentReports,
  saveWorkNote,
} from '../../lib/supabase.mjs';
import { answerTelegramChat } from '../../lib/gemini-analyst.mjs';

async function triggerGithubScrape(mode = 'evening') {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPO;
  const workflowFile = process.env.GITHUB_WORKFLOW_FILE || 'daily-agent.yml';

  if (!token || !repo) {
    return {
      ok: false,
      message: 'Chưa cấu hình GITHUB_TOKEN hoặc GITHUB_REPO trên Netlify nên chưa thể kích hoạt quét trực tiếp.',
    };
  }

  const res = await fetch(
    `https://api.github.com/repos/${repo}/actions/workflows/${workflowFile}/dispatches`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ref: 'main',
        inputs: { mode },
      }),
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    return { ok: false, message: `GitHub API lỗi (${res.status}): ${errText}` };
  }

  return { ok: true };
}

function getHelpMessage() {
  return [
    `👋 <b>Chào anh Thái! Em là Trợ lý AI OPPO Đồng Tháp (24/7)</b>`,
    '',
    `⏰ <b>Lịch tự động hàng ngày:</b>`,
    `• <b>08:00 sáng:</b> Tổng hợp ai chưa báo số tổng + đánh giá OPPO vs các hãng khác`,
    `• <b>20:00 tối:</b> Tổng hợp doanh thu & số lượng bán tất cả các hãng trong ngày`,
    '',
    `📌 <b>Lệnh nhanh:</b>`,
    `• /sang — Xem lại báo cáo 08h sáng gần nhất`,
    `• /toi — Xem lại báo cáo 20h tối gần nhất`,
    `• /capnhat — Quét số liệu mới nhất ngay lập tức (hoặc <code>/capnhat sang</code> / <code>/capnhat toi</code>)`,
    `• /tuan — Tổng hợp nhanh 7 ngày gần nhất`,
    `• /note &lt;nội dung&gt; — Lưu ghi chú công việc`,
    `• /notes — Xem danh sách ghi chú đang mở`,
    '',
    `💬 Hoặc cứ <b>nhắn tiếng Việt tự nhiên</b> để hỏi số liệu (vd: <i>"Hôm qua Samsung hơn OPPO bao nhiêu?"</i>, <i>"Tuần này ai hay quên báo số?"</i>).`,
  ].join('\n');
}

export default async (req) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: true, service: 'oppo-sale-telegram-agent' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // 1. Xac thuc secret token cua Telegram Webhook
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (expectedSecret) {
    const incomingSecret = req.headers.get('x-telegram-bot-api-secret-token');
    if (incomingSecret !== expectedSecret) {
      return new Response('Unauthorized', { status: 401 });
    }
  }

  let update;
  try {
    update = await req.json();
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  const msg = update?.message;
  const text = (msg?.text || '').trim();
  const chatId = msg?.chat?.id;

  if (!chatId || !text) {
    return new Response('OK', { status: 200 });
  }

  // 2. Chi cho phep dung chatId cua chu tai khoan
  const allowedChatId = process.env.TELEGRAM_ALLOWED_CHAT_ID;
  if (allowedChatId && String(chatId) !== String(allowedChatId)) {
    await sendTelegramMessage('⛔ Bot này là trợ lý công việc nội bộ riêng tư.', { chatId }).catch(() => {});
    return new Response('OK', { status: 200 });
  }

  try {
    const lower = text.toLowerCase();

    if (lower === '/start' || lower === '/help') {
      await sendTelegramMessage(getHelpMessage(), { chatId });
      return new Response('OK', { status: 200 });
    }

    if (lower === '/sang') {
      const latest = await getLatestReport('morning');
      const reply = latest
        ? latest.summary_text
        : 'Chưa có báo cáo 08h sáng nào được lưu. Anh gõ <code>/capnhat sang</code> để em quét ngay nhé!';
      await sendTelegramMessage(reply, { chatId });
      return new Response('OK', { status: 200 });
    }

    if (lower === '/toi') {
      const latest = await getLatestReport('evening');
      const reply = latest
        ? latest.summary_text
        : 'Chưa có báo cáo 20h tối nào được lưu. Anh gõ <code>/capnhat toi</code> để em quét ngay nhé!';
      await sendTelegramMessage(reply, { chatId });
      return new Response('OK', { status: 200 });
    }

    if (lower.startsWith('/capnhat')) {
      const mode = lower.includes('sang') || lower.includes('sáng') ? 'morning' : 'evening';
      await sendTelegramMessage(
        `⏳ Đang kích hoạt Cloud Agent truy cập dashboard OPPO lấy báo cáo <b>${
          mode === 'morning' ? '08h Sáng (Chưa báo số + So sánh OPPO)' : '20h Tối (Doanh thu & SL tất cả hãng)'
        }</b>...\nSẽ gửi kết quả trong khoảng 45–60 giây nữa ạ!`,
        { chatId }
      );
      const result = await triggerGithubScrape(mode);
      if (!result.ok) {
        await sendTelegramMessage(`⚠️ ${escapeHtml(result.message)}`, { chatId });
      }
      return new Response('OK', { status: 200 });
    }

    if (lower.startsWith('/note ')) {
      const content = text.slice(6).trim();
      if (!content) {
        await sendTelegramMessage('Anh nhập theo cú pháp: <code>/note Gọi nhắc shop Hồng Ngự báo số</code>', {
          chatId,
        });
      } else {
        await saveWorkNote(chatId, content);
        await sendTelegramMessage(`📝 Đã lưu ghi chú:\n• ${escapeHtml(content)}`, { chatId });
      }
      return new Response('OK', { status: 200 });
    }

    if (lower === '/notes') {
      const notes = await getOpenWorkNotes(chatId, 15);
      if (!notes.length) {
        await sendTelegramMessage('📋 Hiện không có ghi chú công việc nào đang mở.', { chatId });
      } else {
        const list = notes.map((n, i) => `${i + 1}. ${escapeHtml(n.content)}`).join('\n');
        await sendTelegramMessage(`📋 <b>Ghi chú công việc của anh:</b>\n${list}`, { chatId });
      }
      return new Response('OK', { status: 200 });
    }

    // 3. Lenh /tuan hoac chat tu nhien -> hoi Gemini AI dua tren du lieu Supabase
    const [recentReports, openNotes, chatHistory] = await Promise.all([
      getRecentReports(7),
      getOpenWorkNotes(chatId, 10),
      getRecentChatHistory(chatId, 8),
    ]);

    const promptText =
      lower === '/tuan'
        ? 'Hãy tổng hợp báo cáo tuần từ 7 ngày dữ liệu gần nhất: tổng doanh thu & S.O OPPO so với các hãng khác, xu hướng tăng giảm và những điểm cần lưu ý tuần tới.'
        : text;

    const aiReply = await answerTelegramChat({
      userMessage: promptText,
      recentReports,
      openNotes,
      chatHistory,
    });

    await Promise.all([
      appendChatHistory(chatId, 'user', text),
      appendChatHistory(chatId, 'assistant', aiReply),
      sendTelegramMessage(escapeHtml(aiReply), { chatId }),
    ]);
  } catch (err) {
    console.error('[Webhook] Error:', err);
    await sendTelegramMessage(`⚠️ Có lỗi khi xử lý yêu cầu: <code>${escapeHtml(err.message)}</code>`, {
      chatId,
    }).catch(() => {});
  }

  return new Response('OK', { status: 200 });
};

export const config = {
  path: '/api/telegram-webhook',
};
