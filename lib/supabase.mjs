import { createClient } from '@supabase/supabase-js';

let cachedClient = null;

export function getSupabase() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  if (!cachedClient) {
    cachedClient = createClient(url, key, {
      auth: { persistSession: false },
    });
  }
  return cachedClient;
}

export async function saveDailyReport({ reportDate, reportType, summaryText, aiAnalysis, rawData }) {
  const sb = getSupabase();
  if (!sb) return null;
  const { data, error } = await sb
    .from('daily_reports')
    .insert({
      report_date: reportDate,
      report_type: reportType,
      summary_text: summaryText,
      ai_analysis: aiAnalysis || null,
      raw_data: rawData || {},
    })
    .select()
    .single();
  if (error) {
    console.error('[Supabase] Loi luu daily_reports:', error.message);
    return null;
  }
  return data;
}

export async function getLatestReport(reportType) {
  const sb = getSupabase();
  if (!sb) return null;
  let query = sb
    .from('daily_reports')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(1);
  if (reportType) query = query.eq('report_type', reportType);
  const { data, error } = await query;
  if (error || !data?.length) return null;
  return data[0];
}

export async function getRecentReports(days = 7) {
  const sb = getSupabase();
  if (!sb) return [];
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await sb
    .from('daily_reports')
    .select('report_date, report_type, summary_text, ai_analysis, raw_data, created_at')
    .gte('created_at', since)
    .order('report_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(30);
  if (error) return [];
  return data || [];
}

export async function saveWorkNote(chatId, content) {
  const sb = getSupabase();
  if (!sb) return null;
  const { data, error } = await sb
    .from('work_notes')
    .insert({ chat_id: String(chatId), content })
    .select()
    .single();
  if (error) return null;
  return data;
}

export async function getOpenWorkNotes(chatId, limit = 10) {
  const sb = getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from('work_notes')
    .select('id, content, created_at')
    .eq('chat_id', String(chatId))
    .eq('status', 'open')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [];
  return data || [];
}

export async function appendChatHistory(chatId, role, message) {
  const sb = getSupabase();
  if (!sb) return;
  await sb.from('chat_history').insert({
    chat_id: String(chatId),
    role,
    message: String(message).slice(0, 4000),
  });
}

export async function getRecentChatHistory(chatId, limit = 8) {
  const sb = getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from('chat_history')
    .select('role, message, created_at')
    .eq('chat_id', String(chatId))
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data || []).reverse();
}
