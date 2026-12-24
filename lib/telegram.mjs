/**
 * Da ngat toan bo lien ket voi Telegram theo yeu cau nguoi dung.
 * Giu ham rong de cac script cu khong bi loi import nhung TUYET DOI khong gui tin nhan nao.
 */

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export async function sendTelegramMessage() {
  console.log('[Telegram] Da ngat ket noi hoan toan -> bo qua gui tin.');
  return [{ ok: true, disabled: true }];
}
