/**
 * Chay 1 lan sau khi deploy Netlify de dang ky Webhook Telegram:
 * TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... NETLIFY_SITE_URL=https://ten-site.netlify.app npm run webhook:set
 */

const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const siteUrl = (process.env.NETLIFY_SITE_URL || '').replace(/\/$/, '');

if (!token || !siteUrl) {
  console.error('Thieu TELEGRAM_BOT_TOKEN hoac NETLIFY_SITE_URL.');
  process.exit(1);
}

const webhookUrl = `${siteUrl}/api/telegram-webhook`;

const res = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    url: webhookUrl,
    secret_token: secret || undefined,
    allowed_updates: ['message'],
  }),
});

const data = await res.json();
console.log('Ket qua setWebhook:', JSON.stringify(data, null, 2));
