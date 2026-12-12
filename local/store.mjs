import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_FILE = path.join(ROOT, 'local', '.local-data.json');
export const isSupabase = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const baseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const demo = { profiles: [], tasks: [], events: [], inbox: [], checkins: [], reviews: [], memories: [], financial_transactions: [], financial_budgets: [], financial_goals: [] };

if (!isSupabase && existsSync(DATA_FILE)) {
  try { Object.assign(demo, JSON.parse(readFileSync(DATA_FILE, 'utf8'))); }
  catch (error) { console.warn('Local demo data could not be loaded:', error.message); }
}

function saveDemo() {
  if (!isSupabase) writeFileSync(DATA_FILE, JSON.stringify(demo, null, 2), 'utf8');
}

async function rest(table, { method = 'GET', query = '', body, prefer } = {}) {
  if (!isSupabase) return null;
  const headers = { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, 'content-type': 'application/json' };
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(`${baseUrl}/rest/v1/${table}${query ? `?${query}` : ''}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`Supabase ${response.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : [];
}

function filters(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === 'string' && /^(eq|is|lt|lte|gt|gte|in)\./.test(value) ? value : `eq.${value}`]));
}

export async function getProfile(id, identity = {}) {
  if (isSupabase) {
    const q = new URLSearchParams({ select: '*', telegram_id: `eq.${id}`, limit: '1' });
    const found = (await rest('ikredo_profiles', { query: q.toString() }))?.[0];
    if (found) return found;
    const profile = { telegram_id: id, first_name: identity.first_name || '', username: identity.username || null };
    return (await rest('ikredo_profiles', { method: 'POST', query: 'select=*', body: profile, prefer: 'return=representation' }))[0];
  }
  let profile = demo.profiles.find(row => String(row.telegram_id) === String(id));
  if (!profile) {
    profile = { telegram_id: id, first_name: identity.first_name || '', username: identity.username || null, timezone: 'Europe/Minsk', financial_currency: 'BYN', workday_start: '09:00', workday_end: '17:00', quiet_start: '22:30', quiet_end: '08:00', daily_capacity_minutes: 360, buffer_minutes: 15, preferred_focus_minutes: 25, hint_style: 'concise', reminders_enabled: true, morning_review_time: '08:30', evening_review_time: '20:30', energy_level: 3, mood_level: 3, created_at: new Date().toISOString() };
    demo.profiles.push(profile); saveDemo();
  }
  return profile;
}

export async function updateProfile(id, patch) {
  const allowed = ['timezone', 'financial_currency', 'workday_start', 'workday_end', 'quiet_start', 'quiet_end', 'daily_capacity_minutes', 'buffer_minutes', 'preferred_focus_minutes', 'hint_style', 'reminders_enabled', 'morning_review_time', 'evening_review_time', 'energy_level', 'mood_level', 'productive_hours', 'projects', 'updated_at'];
  const safe = Object.fromEntries(Object.entries(patch).filter(([key]) => allowed.includes(key)));
  safe.updated_at = new Date().toISOString();
  if (isSupabase) {
    const q = new URLSearchParams({ telegram_id: `eq.${id}`, select: '*' });
    const rows = await rest('ikredo_profiles', { method: 'PATCH', query: q.toString(), body: safe, prefer: 'return=representation' });
    return rows?.[0] || getProfile(id);
  }
  const profile = await getProfile(id);
  Object.assign(profile, safe); saveDemo(); return profile;
}

export async function listRows(table, userId, { all = true, limit = 1000 } = {}) {
  const config = { tasks: { order: 'scheduled_at.asc.nullslast,created_at.desc' }, inbox: { order: 'created_at.desc' }, events: { order: 'created_at.desc' }, checkins: { order: 'day_key.desc' }, reviews: { order: 'day_key.desc' }, memories: { order: 'updated_at.desc' }, financial_transactions: { order: 'occurred_at.desc' }, financial_budgets: { order: 'created_at.desc' }, financial_goals: { order: 'created_at.desc' } }[table];
  if (!config) throw new Error('Unsupported data collection.');
  if (isSupabase) {
    const rows = [];
    const pageSize = Math.min(1000, limit);
    for (let offset = 0; offset < limit; offset += pageSize) {
      const filtersObj = { select: '*', telegram_id: `eq.${userId}`, order: config.order, limit: String(Math.min(pageSize, limit - offset)), offset: String(offset) };
      if (table === 'tasks' && !all) filtersObj.status = 'eq.open';
      const page = (await rest(`ikredo_${table}`, { query: new URLSearchParams(filtersObj).toString() })) || [];
      rows.push(...page);
      if (page.length < pageSize) break;
    }
    return rows;
  }
  let rows = demo[table].filter(row => String(row.telegram_id) === String(userId));
  if (table === 'tasks' && !all) rows = rows.filter(row => row.status === 'open');
  return rows.sort((a, b) => String(b.created_at || b.day_key || '').localeCompare(String(a.created_at || a.day_key || ''))).slice(0, limit);
}

export async function listProfiles() {
  if (isSupabase) return (await rest('ikredo_profiles', { query: new URLSearchParams({ select: '*', reminders_enabled: 'eq.true', limit: '1000' }).toString() })) || [];
  return demo.profiles.filter(profile => profile.reminders_enabled !== false);
}

export async function insertRow(table, row) {
  const clean = Object.fromEntries(Object.entries(row).filter(([key, value]) => value !== undefined && !['id', 'created_at', 'updated_at'].includes(key)));
  if (isSupabase) return (await rest(`ikredo_${table}`, { method: 'POST', query: 'select=*', body: clean, prefer: 'return=representation' }))?.[0];
  const created = { ...clean, id: randomUUID(), created_at: new Date().toISOString() };
  if (!demo[table]) throw new Error('Unsupported data collection.');
  demo[table].unshift(created); saveDemo(); return created;
}

export async function updateRow(table, userId, id, patch) {
  if (isSupabase) {
    const q = new URLSearchParams({ ...filters({ id, telegram_id: userId }), select: '*' });
    return (await rest(`ikredo_${table}`, { method: 'PATCH', query: q.toString(), body: { ...patch, updated_at: new Date().toISOString() }, prefer: 'return=representation' }))?.[0] || null;
  }
  const row = demo[table]?.find(item => item.id === id && String(item.telegram_id) === String(userId));
  if (!row) return null;
  Object.assign(row, patch, { updated_at: new Date().toISOString() }); saveDemo(); return row;
}

export async function deleteRow(table, userId, id) {
  if (isSupabase) {
    const q = new URLSearchParams(filters({ id, telegram_id: userId }));
    await rest(`ikredo_${table}`, { method: 'DELETE', query: q.toString() }); return true;
  }
  const index = demo[table]?.findIndex(item => item.id === id && String(item.telegram_id) === String(userId)) ?? -1;
  if (index < 0) return false;
  demo[table].splice(index, 1); saveDemo(); return true;
}

export async function findRow(table, userId, id) {
  if (isSupabase) {
    const q = new URLSearchParams({ ...filters({ id, telegram_id: userId }), select: '*', limit: '1' });
    return (await rest(`ikredo_${table}`, { query: q.toString() }))?.[0] || null;
  }
  return demo[table]?.find(item => item.id === id && String(item.telegram_id) === String(userId)) || null;
}

export async function userData(userId) {
  const profile = await getProfile(userId);
  const [tasks, inbox, events, checkins, reviews, memories, financial_transactions, financial_budgets, financial_goals] = await Promise.all(['tasks', 'inbox', 'events', 'checkins', 'reviews', 'memories', 'financial_transactions', 'financial_budgets', 'financial_goals'].map(table => listRows(table, userId, { all: true, limit: 5000 })));
  return { profile, tasks, inbox, events, checkins, reviews, memories, financial_transactions, financial_budgets, financial_goals };
}

export async function deleteUser(userId) {
  if (isSupabase) {
    for (const table of ['ikredo_events', 'ikredo_checkins', 'ikredo_reviews', 'ikredo_inbox', 'ikredo_memories', 'ikredo_financial_transactions', 'ikredo_financial_budgets', 'ikredo_financial_goals', 'ikredo_tasks', 'ikredo_profiles']) {
      const q = new URLSearchParams({ telegram_id: `eq.${userId}` });
      await rest(table, { method: 'DELETE', query: q.toString() });
    }
    return;
  }
  for (const table of Object.keys(demo)) demo[table] = demo[table].filter(row => String(row.telegram_id) !== String(userId));
  saveDemo();
}

export async function hasReview(userId, dayKey, kind) {
  if (isSupabase) {
    const q = new URLSearchParams({ select: 'id', telegram_id: `eq.${userId}`, day_key: `eq.${dayKey}`, kind: `eq.${kind}`, limit: '1' });
    return (await rest('ikredo_reviews', { query: q.toString() })).length > 0;
  }
  return demo.reviews.some(row => String(row.telegram_id) === String(userId) && row.day_key === dayKey && row.kind === kind);
}

export async function addEvent(userId, taskId, type, details = {}) {
  return insertRow('events', { telegram_id: userId, task_id: taskId || null, type, details });
}
