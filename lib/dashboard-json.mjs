import fs from 'node:fs';
import path from 'node:path';

export function saveDashboardJson(filename, payload) {
  const dir = path.resolve('public/data');
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`[Dashboard JSON] Da luu: ${filePath}`);
  return filePath;
}

export function shouldSendTelegram() {
  const skip = String(process.env.SKIP_TELEGRAM || '').toLowerCase();
  return !(skip === 'true' || skip === '1' || skip === 'yes');
}
