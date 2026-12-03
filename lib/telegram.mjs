/**
 * Gui tin nhan qua Telegram Bot API (ho tro HTML va tu dong chia tin > 4000 ky tu)
 */

const TELEGRAM_LIMIT = 3900;

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function splitMessage(text, maxLen = TELEGRAM_LIMIT) {
  if (text.length <= maxLen) return [text];
  const chunks = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let idx = remaining.lastIndexOf('\n', maxLen);
    if (idx < maxLen * 0.5) idx = maxLen;
    chunks.push(remaining.slice(0, idx));
    remaining = remaining.slice(idx).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export async function sendTelegramMessage(text, { chatId, parseMode = 'HTML', replyToMessageId } = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const targetChatId = chatId || process.env.TELEGRAM_ALLOWED_CHAT_ID;

  if (!token) throw new Error('Thieu bien moi truong TELEGRAM_BOT_TOKEN');
  if (!targetChatId) throw new Error('Thieu bien moi truong TELEGRAM_ALLOWED_CHAT_ID');

  const chunks = splitMessage(text);
  const results = [];

  for (let i = 0; i < chunks.length; i++) {
    const body = {
      chat_id: targetChatId,
      text: chunks[i],
      disable_web_page_preview: true,
    };
    if (parseMode) body.parse_mode = parseMode;
    if (replyToMessageId && i === 0) body.reply_to_message_id = replyToMessageId;

    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const data = await res.json();
    if (!res.ok || !data.ok) {
      // Fallback sang plain text neu HTML bi loi cu phap
      if (parseMode === 'HTML') {
        const plainRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: targetChatId,
            text: chunks[i].replace(/<[^>]+>/g, ''),
            disable_web_page_preview: true,
          }),
        });
        const plainData = await plainRes.json();
        if (!plainRes.ok || !plainData.ok) {
          throw new Error(`Telegram sendMessage failed: ${JSON.stringify(plainData)}`);
        }
        results.push(plainData);
        continue;
      }
      throw new Error(`Telegram sendMessage failed: ${JSON.stringify(data)}`);
    }
    results.push(data);
  }

  return results;
}
