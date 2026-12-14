import './env.mjs';
import http from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getProfile, updateProfile, listRows, listProfiles, insertRow, updateRow, deleteRow, findRow, userData, deleteUser, hasReview, addEvent, isSupabase } from './store.mjs';
import { AI_CONFIGURED, understandMessage, understandDayAvailability, understandFinanceMessage, extractReceiptImage, financeAdvice, planTask, simpleTip, stuckHelp, triageNote, naturalSearchTerms, dailyReview } from './ai.mjs';
import { dailyPlan, localDateKey, localDateTimeToUtc, parseRecurrence, nextOccurrence, riskForTask, scheduleUnplanned, chooseTask, zonedParts, addLocalDays } from './planner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 4173);
let activePort = PORT;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const MINI_APP_URL = process.env.MINI_APP_URL || '';
const ALLOWED_TELEGRAM_IDS = new Set((process.env.TELEGRAM_ALLOWED_USER_IDS || '').split(',').map(value => value.trim()).filter(value => /^\d+$/.test(value)));
const MINI_APP_ENABLED = (() => { try { return new URL(MINI_APP_URL).protocol === 'https:'; } catch { return false; } })();
let botOffset = 0;
let reminderScanBusy = false;

function sendJson(res, status, value, headers = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', ...headers });
  res.end(body);
}

async function requestJson(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 100_000) throw Object.assign(new Error('Request too large.'), { status: 413 });
  }
  try { return text ? JSON.parse(text) : {}; } catch { throw Object.assign(new Error('Invalid JSON.'), { status: 400 }); }
}

function validateInitData(raw) {
  if (!raw) return { error: 'missing_init_data' };
  if (!BOT_TOKEN) return { error: 'bot_token_missing' };
  const params = new URLSearchParams(raw);
  const suppliedHash = params.get('hash');
  const authDate = Number(params.get('auth_date'));
  const now = Date.now() / 1000;
  if (!suppliedHash || !Number.isFinite(authDate)) return { error: 'malformed_init_data' };
  if (now - authDate > 86_400 || authDate - now > 60) return { error: 'expired_init_data' };
  const checkString = [...params.entries()].filter(([key]) => key !== 'hash').sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => `${key}=${value}`).join('\n');
  // Node's createHmac takes (key, message): Telegram requires key="WebAppData", message=bot token.
  const secretKey = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const actualHash = createHmac('sha256', secretKey).update(checkString).digest();
  let expectedHash;
  try { expectedHash = Buffer.from(suppliedHash, 'hex'); } catch { return { error: 'invalid_signature' }; }
  if (actualHash.length !== expectedHash.length || !timingSafeEqual(actualHash, expectedHash)) return { error: 'invalid_signature' };
  try {
    const user = JSON.parse(params.get('user') || '{}');
    if (!/^\d+$/.test(String(user.id || ''))) return { error: 'invalid_user_data' };
    return { identity: { id: String(user.id), first_name: user.first_name || '', username: user.username || null } };
  } catch { return { error: 'invalid_user_data' }; }
}

export function identify(req, url) {
  const validation = validateInitData(req.headers['x-telegram-init-data'] || '');
  if (validation.identity) {
    const identity = validation.identity;
    return ALLOWED_TELEGRAM_IDS.size && !ALLOWED_TELEGRAM_IDS.has(identity.id) ? { ...identity, access_denied: true } : identity;
  }
  const host = req.headers.host || '';
  if (process.env.NODE_ENV !== 'production' && (host.startsWith('localhost:') || host.startsWith('127.0.0.1:')) && url.searchParams.get('demo') === '1') {
    return { id: process.env.LOCAL_TELEGRAM_ID || '123456789', first_name: 'Кредо', username: 'local_demo' };
  }
  const messages = {
    missing_init_data: 'Telegram не передал данные авторизации Mini App. Закрой его и открой заново кнопкой в личном чате с ботом.',
    expired_init_data: 'Данные авторизации Telegram устарели. Закрой Mini App и снова открой его из бота.',
    invalid_signature: 'Подпись Telegram не совпала. Проверь, что BOT_TOKEN в Vercel относится к тому же боту, из которого открыта Mini App.',
    bot_token_missing: 'На сервере не настроен BOT_TOKEN.',
    malformed_init_data: 'Telegram передал неполные данные авторизации. Закрой Mini App и запусти её снова из бота.',
    invalid_user_data: 'В данных авторизации Telegram не найден корректный ID пользователя.',
  };
  return { auth_error: validation.error || 'invalid_user_data', error_message: messages[validation.error] || messages.invalid_user_data };
}

function sanitizeTaskInput(input, profile, existing = {}) {
  const title = String(input.title ?? existing.title ?? '').trim().slice(0, 240);
  if (!title) throw new Error('Название задачи не может быть пустым.');
  const estimated = input.estimated_minutes ?? existing.estimated_minutes ?? profile.preferred_focus_minutes ?? 25;
  const minutes = Number(estimated);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error('Укажи длительность от 1 до 1440 минут.');
  const scheduledAt = input.scheduled_at === '' ? null : input.scheduled_at ?? existing.scheduled_at ?? null;
  const deadlineAt = input.deadline_at === '' ? null : input.deadline_at ?? existing.deadline_at ?? null;
  for (const date of [scheduledAt, deadlineAt]) if (date && Number.isNaN(new Date(date).getTime())) throw new Error('Проверь дату и время.');
  const priority = input.priority ?? existing.priority ?? 'normal';
  if (!['low', 'normal', 'high'].includes(priority)) throw new Error('Неизвестный приоритет.');
  const energy = Number(input.energy_required ?? existing.energy_required ?? profile.energy_level ?? 3);
  if (!Number.isInteger(energy) || energy < 1 || energy > 5) throw new Error('Энергия должна быть от 1 до 5.');
  const dependencies = input.dependency_ids ?? existing.dependency_ids ?? [];
  if (!Array.isArray(dependencies) || dependencies.length > 30) throw new Error('Список зависимостей заполнен некорректно.');
  return {
    title, notes: String(input.notes ?? existing.notes ?? '').trim().slice(0, 4000),
    solution_notes: String(input.solution_notes ?? existing.solution_notes ?? '').trim().slice(0, 4000),
    scheduled_at: scheduledAt ? new Date(scheduledAt).toISOString() : null,
    deadline_at: deadlineAt ? new Date(deadlineAt).toISOString() : null,
    estimated_minutes: minutes, priority, energy_required: energy,
    context: String(input.context ?? existing.context ?? '').trim().slice(0, 80),
    project: String(input.project ?? existing.project ?? '').trim().slice(0, 80),
    recurrence_text: String(input.recurrence_text ?? existing.recurrence_text ?? '').trim().slice(0, 160),
    recurrence: input.recurrence === undefined ? existing.recurrence ?? null : input.recurrence,
    dependency_ids: dependencies.filter(id => typeof id === 'string').slice(0, 30),
    is_private: Boolean(input.is_private ?? existing.is_private ?? false),
  };
}

async function withRisk(tasks, profile) {
  return tasks.map(task => ({ ...task, ...riskForTask(task, tasks, profile) }));
}

async function createTask(user, input, profile) {
  const row = sanitizeTaskInput(input, profile);
  if (!row.recurrence && row.recurrence_text) row.recurrence = parseRecurrence(row.recurrence_text, row.scheduled_at, profile.timezone);
  const plan = await planTask({ title: row.title, notes: row.notes, estimated_minutes: row.estimated_minutes, energy_level: row.energy_required, hint_style: profile.hint_style });
  row.estimated_minutes = input.estimated_minutes ? row.estimated_minutes : plan.estimate_minutes;
  if (input.energy_required === undefined) row.energy_required = plan.energy_required;
  if (!row.project && plan.project) row.project = plan.project;
  row.steps = plan.steps;
  row.success_criteria = plan.success_criteria;
  row.ai_tip = plan.first_step;
  row.telegram_id = user.id;
  row.status = 'open';
  const task = await insertRow('tasks', row);
  await addEvent(user.id, task.id, 'created', { title: task.title, ai_generated: plan.ai_generated });
  return task;
}

async function addCheckin(userId, input, profile) {
  const energy = Math.max(1, Math.min(5, Number(input.energy) || 3));
  const mood = Math.max(1, Math.min(5, Number(input.mood) || 3));
  const dayKey = localDateKey(new Date(), profile.timezone);
  const rows = await listRows('checkins', userId, { limit: 100 });
  const previous = rows.find(row => row.day_key === dayKey);
  const values = { telegram_id: userId, day_key: dayKey, energy, mood, notes: String(input.notes || '').slice(0, 500) };
  if (previous) await updateRow('checkins', userId, previous.id, values);
  else await insertRow('checkins', values);
  await updateProfile(userId, { energy_level: energy, mood_level: mood });
  return { day_key: dayKey, energy, mood };
}

async function weeklyInsights(userId, tasks, events, checkins, profile) {
  const cutoff = Date.now() - 7 * 86_400_000;
  const completed = tasks.filter(task => task.status === 'done' && new Date(task.completed_at || task.updated_at || task.created_at).getTime() >= cutoff);
  const postponed = events.filter(event => event.type === 'postponed' && new Date(event.created_at).getTime() >= cutoff);
  const estimates = completed.filter(task => Number(task.actual_minutes) > 0 && Number(task.estimated_minutes) > 0);
  const estimateRatio = estimates.length ? Math.round(estimates.reduce((sum, task) => sum + task.actual_minutes / task.estimated_minutes, 0) / estimates.length * 100) : null;
  const recent = tasks.filter(task => new Date(task.created_at).getTime() >= cutoff);
  const byProject = Object.entries(recent.reduce((acc, task) => { const key = task.project || 'Без проекта'; acc[key] = (acc[key] || 0) + (task.status === 'done' ? 1 : 0); return acc; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([project, done]) => ({ project, done }));
  const overdue = tasks.filter(task => task.status === 'open' && task.deadline_at && new Date(task.deadline_at) < new Date()).length;
  const movedOften = tasks.filter(task => task.postponed_count >= 2).sort((a, b) => b.postponed_count - a.postponed_count).slice(0, 3).map(task => ({ title: task.is_private ? 'Закрытая задача' : task.title, count: task.postponed_count }));
  const avgEnergy = checkins.length ? Math.round(checkins.slice(0, 7).reduce((sum, row) => sum + row.energy, 0) / Math.min(7, checkins.length) * 10) / 10 : profile.energy_level;
  return { completed_count: completed.length, created_count: recent.length, postponed_count: postponed.length, overdue_count: overdue, estimate_accuracy: estimateRatio, by_project: byProject, moved_often: movedOften, average_energy: avgEnergy, best_focus_minutes: profile.preferred_focus_minutes || 25 };
}

function isQuietNow(profile, now = new Date()) {
  const p = zonedParts(now, profile.timezone || 'Europe/Minsk');
  const current = Number(p.hour) * 60 + Number(p.minute);
  const start = profile.quiet_start || '22:30'; const end = profile.quiet_end || '08:00';
  const a = Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5));
  const b = Number(end.slice(0, 2)) * 60 + Number(end.slice(3, 5));
  return a > b ? current >= a || current < b : current >= a && current < b;
}

function atReviewTime(now, time, profile) {
  const p = zonedParts(now, profile.timezone || 'Europe/Minsk');
  return `${p.hour}:${p.minute}` === time;
}

async function makeReview(profile, tasks, kind) {
  const today = localDateKey(new Date(), profile.timezone);
  const todayTasks = tasks.filter(task => task.status === 'open' && (!task.scheduled_at || localDateKey(new Date(task.scheduled_at), profile.timezone) === today));
  const plan = dailyPlan(tasks, profile, today);
  if (kind === 'morning') {
    const list = todayTasks.slice(0, 10).map(task => `• ${task.is_private ? '🔒 Закрытая задача' : task.title}${task.scheduled_at ? ` · ${new Date(task.scheduled_at).toLocaleTimeString('ru-RU', { timeZone: profile.timezone, hour: '2-digit', minute: '2-digit' })}` : ' · без времени'}${task.estimated_minutes ? ` · ${task.estimated_minutes} мин` : ''}`).join('\n');
    if (!todayTasks.length) return 'Доброе утро! На сегодня задач пока нет. Можешь в любой момент написать мне, что добавить или что планируешь сделать.';
    const nearest = todayTasks.filter(task => task.scheduled_at).sort((a,b) => new Date(a.scheduled_at)-new Date(b.scheduled_at))[0] || todayTasks[0];
    const next = nearest.is_private ? '' : `\n\nПервый простой шаг: ${nearest.ai_tip || simpleTip(nearest.title, nearest.notes)}`;
    return `Доброе утро! Вот что есть на сегодня:\n${list}\n\nВсего примерно ${todayTasks.reduce((sum, task) => sum + Number(task.estimated_minutes || 0), 0)} минут.${plan.warning ? `\n${plan.warning}` : ''}${next}\n\nБудет время выполнить? Ответь обычным сообщением, например: «успею забрать заказ, а отчёт перенеси на завтра» — я обновлю план.`;
  }
  const done = tasks.filter(task => task.status === 'done' && task.completed_at && localDateKey(new Date(task.completed_at), profile.timezone) === today).length;
  const pending = tasks.filter(task => task.status === 'open' && task.scheduled_at && localDateKey(new Date(task.scheduled_at), profile.timezone) === today);
  const ai = await dailyReview(kind, { completed: done, remaining: pending.filter(task => !task.is_private).map(task => ({ title: task.title, minutes: task.estimated_minutes, priority: task.priority })), energy: profile.energy_level, mood: profile.mood_level, overload: plan.warning }, profile.hint_style);
  if (ai) return ai;
  return `Вечерний обзор IKredo\nСегодня завершено: ${done}. Осталось в плане: ${pending.length}.\n\nЧто получилось хорошо? Что перенести на завтра? Можно ответить сюда или отметить задачи в Mini App.`;
}

export async function runDailyPromptScheduler() {
  if (!BOT_TOKEN) return { sent: 0, skipped: 'bot_token_missing' };
  const profiles = await listProfiles(); let sent = 0;
  const now = new Date();
  for (const profile of profiles) {
    if (!profile.reminders_enabled) continue;
    const userId = String(profile.telegram_id); const dayKey = localDateKey(now, profile.timezone || 'Europe/Minsk');
    if (await hasReview(userId, dayKey, 'morning')) continue;
    if (isQuietNow(profile, now)) continue;
    const tasks = await listRows('tasks', userId, { all: false, limit: 1000 });
    const content = await makeReview(profile, tasks, 'morning');
    const review = await insertRow('reviews', { telegram_id: userId, day_key: dayKey, kind: 'morning', content, response: '' });
    await notifyUser(userId, content);
    await addEvent(userId, null, 'review_sent', { review_id: review.id, kind: 'morning', day_key: dayKey, source: 'daily_plan_checkin' });
    sent++;
  }
  return { sent };
}

async function adaptPlanForTomorrow(userId, profile) {
  const today = localDateKey(new Date(), profile.timezone);
  const tomorrow = addLocalDays(today, 1);
  const tasks = await listRows('tasks', userId, { all: false, limit: 1000 });
  const carry = tasks.filter(task => task.scheduled_at && localDateKey(new Date(task.scheduled_at), profile.timezone) === today);
  for (const task of carry) {
    await updateRow('tasks', userId, task.id, { scheduled_at: null, steps: (task.steps || []).map(step => ({ ...step, scheduled_at: null })), reminder_sent_at: null, postponed_count: (task.postponed_count || 0) + 1 });
    await addEvent(userId, task.id, 'postponed', { from: task.scheduled_at, to: null, reason: 'Вечерний обзор: перенёс незавершённое дело в план на завтра.' });
  }
  const updated = await listRows('tasks', userId, { all: false, limit: 1000 });
  const plan = scheduleUnplanned(updated, profile, tomorrow, 5);
  for (const placement of plan.placements) {
    await updateRow('tasks', userId, placement.id, { scheduled_at: placement.scheduled_at, ...(placement.steps ? { steps: placement.steps } : {}) });
    await addEvent(userId, placement.id, 'scheduled', { schedule_blocks: placement.schedule_blocks, source: 'evening_review' });
  }
  return { carried_count: carry.length, scheduled_count: plan.placements.length, unscheduled_count: plan.unscheduled_count, tomorrow };
}

async function notifyUser(chatId, text, markup) {
  if (!BOT_TOKEN) return;
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, text, ...(markup ? { reply_markup: markup } : {}) }) });
  const data = await response.json();
  if (!data.ok) throw new Error(data.description || 'Telegram sendMessage failed.');
}

async function setMiniAppMenuButton(chatId) {
  if (!BOT_TOKEN || !MINI_APP_ENABLED) return;
  try {
    const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setChatMenuButton`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, menu_button: { type: 'web_app', text: 'IKredo', web_app: { url: MINI_APP_URL } } }),
    });
    const result = await response.json();
    if (!result.ok) console.warn('Telegram menu button was not configured:', result.description || 'unknown error');
  } catch (error) { console.warn('Telegram menu button was not configured:', error.message); }
}

const FINANCE_HINT = /(купил|купила|купили|потратил|потратила|оплатил|оплатила|чек|зарплат|получил|получила|доход|расход|бюджет|накоп|эконом|финанс|подписк|покупк|перев[её]л|выручк|стоит ли купить|сколько потратил|сколько заработал|сколько денег|мои траты|мои расходы|мои доходы|мои цели|цель накоплений|кофе за|обед за|магазин за|потрачено|валюта по умолчанию)|\d[\d\s,.]*\s?(byn|бел\.руб|руб\.?|usd|eur|\$|€)/i;

function money(value, currency) { return `${Number(value || 0).toFixed(2)} ${currency || 'BYN'}`; }
function financialPeriod(dateKey, period, timezone) {
  if (period === 'all') return null;
  const [year, month, day] = dateKey.split('-').map(Number);
  if (period === 'week') return localDateTimeToUtc(addLocalDays(dateKey, -6), '00:00', timezone);
  if (period === 'year') return localDateTimeToUtc(`${year}-01-01`, '00:00', timezone);
  return localDateTimeToUtc(`${year}-${String(month).padStart(2, '0')}-01`, '00:00', timezone);
}

async function financialSnapshot(userId, profile, period = 'month') {
  const [transactions, budgets, goals] = await Promise.all([
    listRows('financial_transactions', userId, { limit: 1500 }),
    listRows('financial_budgets', userId, { limit: 200 }),
    listRows('financial_goals', userId, { limit: 200 }),
  ]);
  const today = localDateKey(new Date(), profile.timezone || 'Europe/Minsk');
  const since = financialPeriod(today, period, profile.timezone || 'Europe/Minsk');
  const selected = transactions.filter(row => !since || new Date(row.occurred_at) >= since);
  const currency = profile.financial_currency || 'BYN';
  const sameCurrency = selected.filter(row => row.currency === currency);
  const totals = (type) => sameCurrency.filter(row => row.type === type).reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const expensesByCategory = {};
  for (const row of sameCurrency.filter(item => item.type === 'expense')) expensesByCategory[row.category || 'other'] = (expensesByCategory[row.category || 'other'] || 0) + Number(row.amount || 0);
  return { transactions, budgets, goals, selected, currency, income: totals('income'), expenses: totals('expense'), expensesByCategory, today };
}

async function financeTextReply(user, chatId, text, profile) {
  const snapshot = await financialSnapshot(user.id, profile);
  const intent = AI_CONFIGURED ? await understandFinanceMessage(text, { today: snapshot.today, timezone: profile.timezone, currency: snapshot.currency, summary: { currency: snapshot.currency, current_month_income: snapshot.income, current_month_expenses: snapshot.expenses, categories: snapshot.expensesByCategory, active_budgets: snapshot.budgets.filter(item => item.active !== false).map(({ category, amount, currency: cur, period }) => ({ category, amount, currency: cur, period })), goals: snapshot.goals.filter(item => item.status !== 'completed').map(({ name, target_amount, current_amount, currency }) => ({ name, target_amount, current_amount, currency })) } }) : null;
  if (!intent) {
    const match = text.match(/(\d+(?:[.,]\d{1,2})?)\s*(byn|бел\.руб|руб\.?|usd|eur|\$|€)?/i);
    if (!match) return 'Не смог определить сумму. Напиши, например: «купил продукты за 28 BYN» или «получил зарплату 1800 BYN».';
    const isIncome = /зарплат|получил|получила|доход|заработал/i.test(text);
    const rawCurrency = (match[2] || '').toLowerCase();
    const currency = /usd|\$/.test(rawCurrency) ? 'USD' : /eur|€/.test(rawCurrency) ? 'EUR' : /руб/.test(rawCurrency) ? 'RUB' : profile.financial_currency || 'BYN';
    const transaction = await insertRow('financial_transactions', { telegram_id: user.id, type: isIncome ? 'income' : 'expense', amount: Number(match[1].replace(/\s/g, '').replace(',', '.')), currency, category: 'other', description: text.slice(0, 500), occurred_at: new Date().toISOString(), source: 'text' });
    return `Записал ${isIncome ? 'доход' : 'расход'} ${money(transaction.amount, transaction.currency)}. Категорию можно уточнить сообщением, например: «это продукты».`;
  }
  const tx = intent.transaction || {};
  const currency = /^[A-Z]{3}$/.test(String(tx.currency || intent.currency || '')) ? String(tx.currency || intent.currency) : snapshot.currency;
  if (intent.action === 'record_transaction') {
    if (!['income', 'expense'].includes(tx.type) || !(Number(tx.amount) > 0) || Number(tx.amount) > 1e9) return 'Уточни, пожалуйста, сумму и валюту. Пример: «купил продукты за 28 BYN».';
    const uniqueId = intent.receipt_file_unique_id || null;
    if (uniqueId && snapshot.transactions.some(row => row.receipt_file_unique_id === uniqueId)) return 'Этот чек уже был добавлен — повторно записывать не стал.';
    const row = await insertRow('financial_transactions', { telegram_id: user.id, type: tx.type, amount: Number(Number(tx.amount).toFixed(2)), currency, category: String(tx.category || 'other').slice(0, 40), merchant: String(tx.merchant || '').slice(0, 120), description: String(tx.description || text).slice(0, 500), occurred_at: tx.occurred_at && !Number.isNaN(Date.parse(tx.occurred_at)) ? new Date(tx.occurred_at).toISOString() : new Date().toISOString(), payment_method: String(tx.payment_method || '').slice(0, 40), is_recurring: Boolean(tx.is_recurring), source: uniqueId ? 'receipt' : 'text', receipt_file_unique_id: uniqueId, receipt_items: Array.isArray(intent.receipt_items) ? intent.receipt_items.slice(0, 50) : [] });
    await addEvent(user.id, null, 'finance_transaction_recorded', { transaction_id: row.id, type: row.type, amount: row.amount, currency: row.currency, category: row.category });
    let warning = '';
    if (row.type === 'expense') {
      const budget = snapshot.budgets.find(item => item.active !== false && item.category === row.category && item.currency === row.currency);
      if (budget) {
        const monthStart = financialPeriod(snapshot.today, 'month', profile.timezone || 'Europe/Minsk');
        const spent = snapshot.transactions.filter(item => item.type === 'expense' && item.category === row.category && item.currency === row.currency && new Date(item.occurred_at) >= monthStart).reduce((sum,item) => sum + Number(item.amount || 0), 0) + Number(row.amount);
        if (spent >= Number(budget.amount)) warning = `\n⚠️ Лимит «${row.category}» достигнут: ${money(spent,row.currency)} из ${money(budget.amount,row.currency)}.`;
        else if (spent >= Number(budget.amount) * .8) warning = `\n🔔 Уже использовано ${Math.round(spent/Number(budget.amount)*100)}% бюджета «${row.category}» (${money(spent,row.currency)} из ${money(budget.amount,row.currency)}).`;
      }
    }
    return `${row.type === 'income' ? 'Записал доход' : 'Записал расход'}: ${money(row.amount, row.currency)}${row.merchant ? ` · ${row.merchant}` : ''}${row.category && row.category !== 'other' ? ` · ${row.category}` : ''}.${warning}`;
  }
  if (intent.action === 'set_currency') {
    if (!/^[A-Z]{3}$/.test(String(intent.currency || ''))) return 'Не смог определить код валюты. Напиши, например: «установи основную валюту BYN».';
    await updateProfile(user.id, { financial_currency: intent.currency });
    return `Основная валюта установлена: ${intent.currency}. Новые записи без указанной валюты буду считать в ней.`;
  }
  if (intent.action === 'summary') {
    const period = ['week', 'year', 'all'].includes(intent.period) ? intent.period : 'month';
    const data = period === 'month' ? snapshot : await financialSnapshot(user.id, profile, period);
    const labels = { week: 'за последние 7 дней', month: 'за этот месяц', year: 'за этот год', all: 'за всё время' };
    const categories = Object.entries(data.expensesByCategory).sort((a,b) => b[1]-a[1]).slice(0, 5).map(([name, amount]) => `• ${name}: ${money(amount, data.currency)}`).join('\n');
    const otherCurrencies = new Set(data.selected.map(row => row.currency).filter(value => value !== data.currency));
    let pace = '';
    if (period === 'month') {
      const [, month, day] = data.today.split('-').map(Number);
      const daysInMonth = new Date(Date.UTC(Number(data.today.slice(0,4)), month, 0)).getUTCDate();
      const forecast = data.expenses / Math.max(1, day) * daysInMonth;
      pace = `\nТемп расходов: около ${money(forecast, data.currency)} за месяц, если сохранится текущий ритм.${data.income > 0 && forecast > data.income ? '\n⚠️ При таком темпе расходы могут превысить учтённые доходы.' : ''}`;
    }
    const activeBudgets = data.budgets.filter(item => item.active !== false && item.currency === data.currency);
    const budgetWarnings = period === 'month' ? activeBudgets.map(b => { const used = data.expensesByCategory[b.category] || 0; const pct = used / Number(b.amount); return pct >= .8 ? `\n• Лимит «${b.category}»: ${money(used,data.currency)} из ${money(b.amount,data.currency)} (${Math.round(pct*100)}%)` : ''; }).filter(Boolean).join('') : '';
    return `Финансы ${labels[period]} (${data.currency}):\n📥 Доходы: ${money(data.income, data.currency)}\n📤 Расходы: ${money(data.expenses, data.currency)}\n${data.income-data.expenses >= 0 ? 'Разница' : 'Дефицит'}: ${money(Math.abs(data.income-data.expenses), data.currency)}${categories ? `\n\nРасходы по категориям:\n${categories}` : '\n\nРасходов пока нет.'}${pace}${budgetWarnings ? `\n\nЛимиты, близкие к превышению:${budgetWarnings}` : ''}${otherCurrencies.size ? `\n\nОтдельно в других валютах: ${[...otherCurrencies].join(', ')} (без пересчёта).` : ''}`;
  }
  if (intent.action === 'set_budget') {
    const budget = intent.budget || {};
    if (!budget.category || !(Number(budget.amount) > 0)) return 'Укажи категорию и сумму, например: «бюджет на продукты 400 BYN в месяц».';
    const rows = await listRows('financial_budgets', user.id, { limit: 200 });
    const old = rows.find(row => row.category.toLowerCase() === String(budget.category).toLowerCase() && row.currency === currency && row.active !== false);
    if (old) await updateRow('financial_budgets', user.id, old.id, { amount: Number(budget.amount), period: 'month', active: true });
    else await insertRow('financial_budgets', { telegram_id: user.id, category: String(budget.category).slice(0, 40), amount: Number(budget.amount), currency, period: 'month', active: true });
    return `Бюджет на «${budget.category}»: ${money(budget.amount, currency)} в месяц. Буду показывать потрачено и предупреждать при приближении к лимиту.`;
  }
  if (intent.action === 'list_budgets') {
    const budgets = snapshot.budgets.filter(item => item.active !== false);
    if (!budgets.length) return 'Активных бюджетов пока нет. Например: «бюджет на продукты 400 BYN в месяц».';
    const spent = snapshot.selected.filter(item => item.type === 'expense');
    return `Бюджеты за этот месяц:\n${budgets.map(b => { const used = spent.filter(row => row.category === b.category && row.currency === b.currency).reduce((sum,row) => sum+Number(row.amount),0); return `• ${b.category}: ${money(used,b.currency)} из ${money(b.amount,b.currency)} (${Math.round(used/Number(b.amount)*100)}%)`; }).join('\n')}`;
  }
  if (intent.action === 'list_recurring') {
    const recurring = snapshot.transactions.filter(item => item.type === 'expense' && item.is_recurring);
    return recurring.length ? `Регулярные платежи, которые я записал:\n${recurring.slice(0, 20).map(item => `• ${item.merchant || item.description}: ${money(item.amount,item.currency)} · ${localDateKey(new Date(item.occurred_at),profile.timezone)}`).join('\n')}\n\nОни пока показываются как отдельные списания; прогноз обязательных платежей можно добавить после накопления истории.` : 'Регулярные платежи пока не отмечены. При записи добавь «это ежемесячная подписка», и я помечу её.';
  }
  if (intent.action === 'create_goal') {
    const goal = intent.goal || {};
    if (!goal.name || !(Number(goal.target_amount) > 0)) return 'Для цели нужны название и сумма. Например: «хочу накопить 3000 BYN на отпуск к июлю».';
    const row = await insertRow('financial_goals', { telegram_id: user.id, name: String(goal.name).slice(0, 120), target_amount: Number(goal.target_amount), current_amount: 0, currency, target_date: goal.target_date && !Number.isNaN(Date.parse(goal.target_date)) ? new Date(goal.target_date).toISOString().slice(0,10) : null, status: 'active' });
    return `Создал цель «${row.name}» — ${money(row.target_amount, row.currency)}. Пополнить её можно сообщением «отложил 50 на ${row.name}».`;
  }
  if (intent.action === 'list_goals') {
    const goals = snapshot.goals.filter(item => item.status !== 'completed');
    return goals.length ? `Цели накоплений:\n${goals.map(goal => { const pct = Math.min(100, Math.round(Number(goal.current_amount)/Number(goal.target_amount)*100)); return `• ${goal.name}: ${money(goal.current_amount,goal.currency)} из ${money(goal.target_amount,goal.currency)} (${pct}%)${goal.target_date ? ` · до ${goal.target_date}` : ''}`; }).join('\n')}` : 'Активных целей накоплений пока нет.';
  }
  if (intent.action === 'contribute_goal') {
    const goal = snapshot.goals.find(item => item.status !== 'completed' && (!intent.goal_query || item.name.toLowerCase().includes(String(intent.goal_query).toLowerCase())));
    const amount = Number(intent.contribution_amount);
    if (!goal || !(amount > 0)) return goal ? 'Сколько добавить к цели?' : 'Не нашёл эту цель. Напиши «мои цели», чтобы посмотреть список.';
    const current = Number(goal.current_amount || 0) + amount;
    await updateRow('financial_goals', user.id, goal.id, { current_amount: current, status: current >= Number(goal.target_amount) ? 'completed' : 'active' });
    await insertRow('financial_transactions', { telegram_id: user.id, type: 'saving', amount, currency: goal.currency, category: 'savings', description: `Пополнение цели: ${goal.name}`, occurred_at: new Date().toISOString(), source: 'goal' });
    return `Добавил ${money(amount, goal.currency)} к цели «${goal.name}». Теперь накоплено ${money(current, goal.currency)} из ${money(goal.target_amount, goal.currency)}${current >= Number(goal.target_amount) ? ' 🎉 Цель достигнута!' : '.'}`;
  }
  if (intent.action === 'search') {
    const q = String(intent.query || '').toLocaleLowerCase('ru');
    const found = snapshot.transactions.filter(row => `${row.description} ${row.merchant} ${row.category}`.toLocaleLowerCase('ru').includes(q)).slice(0, 10);
    return found.length ? `Нашёл операции:\n${found.map(row => `• ${localDateKey(new Date(row.occurred_at), profile.timezone)} · ${row.type === 'income' ? '+' : '−'}${money(row.amount,row.currency)} · ${row.merchant || row.category} · ${row.description}`).join('\n')}` : 'Подходящих финансовых операций не нашёл.';
  }
  if (intent.action === 'advice') {
    const data = await financeAdvice(text, { currency: snapshot.currency, current_month_income: snapshot.income, current_month_expenses: snapshot.expenses, expenses_by_category: snapshot.expensesByCategory, budgets: snapshot.budgets, goals: snapshot.goals });
    return data || 'Чтобы оценить покупку, напиши цену, цель покупки и примерно сколько свободно до следующего дохода. Я помогу спокойно взвесить приоритеты.';
  }
  return String(intent.reply || 'Могу записывать доходы и расходы, строить сводки, вести бюджеты и цели накоплений.').slice(0, 3500);
}

async function handleReceipt(message, user, profile) {
  const photo = message.photo?.at(-1);
  const document = message.document?.mime_type?.startsWith('image/') ? message.document : null;
  const file = photo || document;
  if (!file) return false;
  if (!AI_CONFIGURED) { await notifyUser(message.chat.id, 'Чтобы распознавать чеки, добавь OPENROUTER_API_KEY и выбери vision-модель OpenRouter.'); return true; }
  if (Number(file.file_size || 0) > 8 * 1024 * 1024) { await notifyUser(message.chat.id, 'Фото слишком большое для безопасной обработки (лимит 8 МБ). Пришли сжатое фото или напиши сумму текстом.'); return true; }
  const fileInfo = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getFile?file_id=${encodeURIComponent(file.file_id)}`).then(response => response.json());
  if (!fileInfo.ok || !fileInfo.result?.file_path) { await notifyUser(message.chat.id, 'Не удалось получить фото. Попробуй отправить чек ещё раз.'); return true; }
  const imageResponse = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${fileInfo.result.file_path}`);
  if (!imageResponse.ok) { await notifyUser(message.chat.id, 'Не удалось загрузить фото чека. Попробуй ещё раз.'); return true; }
  const bytes = Buffer.from(await imageResponse.arrayBuffer());
  const mime = document?.mime_type || (file.file_path?.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');
  const receipt = await extractReceiptImage(bytes, mime, message.caption || '', profile.financial_currency || 'BYN');
  if (!receipt || receipt.confidence < 0.45) { await notifyUser(message.chat.id, 'Не смог уверенно прочитать итоговую сумму на чеке. Напиши её текстом, например: «потратил 28 BYN на продукты».'); return true; }
  const unique = file.file_unique_id;
  const existing = await listRows('financial_transactions', user.id, { limit: 1500 });
  if (existing.some(row => row.receipt_file_unique_id === unique)) { await notifyUser(message.chat.id, 'Этот чек уже записан, дубль не добавлял.'); return true; }
  const row = await insertRow('financial_transactions', { telegram_id: user.id, type: 'expense', amount: receipt.amount, currency: receipt.currency, category: receipt.category, merchant: receipt.merchant, description: message.caption || `Покупка${receipt.merchant ? ` в ${receipt.merchant}` : ''}`, occurred_at: receipt.occurred_at, source: 'receipt', receipt_file_unique_id: unique, receipt_items: receipt.items });
  await addEvent(user.id, null, 'finance_transaction_recorded', { transaction_id: row.id, source: 'receipt', amount: row.amount, currency: row.currency });
  const items = receipt.items.slice(0, 5).map(item => `\n• ${item.name}${item.quantity > 1 ? ` ×${item.quantity}` : ''}: ${money(item.price, row.currency)}`).join('');
  await notifyUser(message.chat.id, `Записал чек${row.merchant ? ` · ${row.merchant}` : ''}: ${money(row.amount, row.currency)} · ${row.category}.${items}\nЕсли данные распознаны неверно, напиши уточнение, чтобы я помог внести корректную запись.`);
  return true;
}

async function sendJsonExport(chatId, value) {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('document', new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }), 'ikredo-export.json');
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, { method: 'POST', body: form });
  const data = await response.json();
  if (!data.ok) throw new Error(data.description || 'Telegram sendDocument failed.');
}

function findTaskMatch(tasks, action) {
  if (action.target_task_id) return tasks.find(task => task.id === action.target_task_id) || null;
  const query = String(action.task_query || '').toLocaleLowerCase('ru').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!query) return null;
  const exact = tasks.find(task => task.title.toLocaleLowerCase('ru') === query);
  if (exact) return exact;
  const direct = tasks.filter(task => task.title.toLocaleLowerCase('ru').includes(query) || query.includes(task.title.toLocaleLowerCase('ru')));
  if (direct.length === 1) return direct[0];
  const words = query.split(/\s+/).filter(word => word.length > 2);
  const ranked = tasks.map(task => ({ task, score: words.filter(word => task.title.toLocaleLowerCase('ru').includes(word)).length })).sort((a, b) => b.score - a.score);
  return ranked[0]?.score >= Math.max(1, Math.ceil(words.length * 0.6)) && ranked[0].score > (ranked[1]?.score || 0) ? ranked[0].task : null;
}

function formatTaskList(tasks, profile) {
  if (!tasks.length) return 'Задач пока нет. Можешь просто написать, что нужно сделать.';
  return tasks.slice(0, 12).map((task, index) => `${index + 1}. ${task.status === 'done' ? '✅' : '▫️'} ${task.is_private ? 'Закрытая задача' : task.title}${task.scheduled_at ? ` — ${new Date(task.scheduled_at).toLocaleString('ru-RU', { timeZone: profile.timezone, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}${task.deadline_at ? ` · дедлайн ${new Date(task.deadline_at).toLocaleString('ru-RU', { timeZone: profile.timezone, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}`).join('\n');
}

async function agentReply(user, chatId, messageText, profile) {
  if (!AI_CONFIGURED) {
    await insertRow('inbox', { telegram_id: user.id, raw_text: messageText.slice(0, 4000), triage: {}, status: 'new' });
    return 'Сохранил сообщение во входящих. Чтобы я мог сам понимать его и управлять задачами, добавь OPENROUTER_API_KEY в .env и перезапусти сервер.';
  }
  const events = await listRows('events', user.id, { limit: 80 });
  const recent = events.filter(event => ['chat_user', 'chat_assistant'].includes(event.type)).slice(0, 10).reverse().map(event => ({ role: event.type === 'chat_user' ? 'user' : 'assistant', text: String(event.details?.text || '').slice(0, 800) }));
  const [tasks, memories] = await Promise.all([listRows('tasks', user.id, { all: true, limit: 250 }), listRows('memories', user.id, { limit: 100 })]);
  const action = await understandMessage(messageText, {
    today: localDateKey(new Date(), profile.timezone), timezone: profile.timezone,
    tasks: tasks.slice(0, 100).map(task => ({ id: task.id, title: task.title, status: task.status, scheduled_at: task.scheduled_at, deadline_at: task.deadline_at, priority: task.priority, is_private: task.is_private })),
    memories: memories.slice(0, 40).map(memory => ({ key: memory.key, value: memory.value })), recent,
  });
  if (!action) return 'Не смог надёжно разобрать сообщение. Попробуй сформулировать иначе: например, «добавь задачу купить корм завтра после работы».';
  await addEvent(user.id, null, 'chat_user', { text: messageText.slice(0, 4000) });
  let answer = String(action.reply || '').slice(0, 3500);
  const openTasks = tasks.filter(task => task.status === 'open');
  if (action.action === 'create_task' || action.action === 'create_tasks') {
    const inputs = action.action === 'create_task' ? [action.task] : action.tasks;
    if (!Array.isArray(inputs) || !inputs.length) return 'Уточни, пожалуйста, что именно добавить как задачу.';
    const created = [];
    for (const input of inputs.slice(0, 10)) {
      if (!input?.title) continue;
      const task = await createTask(user, input, profile); created.push(task);
    }
    answer = created.length ? `Добавил ${created.length === 1 ? 'задачу' : `задачи (${created.length})`}:\n${created.map(task => `• ${task.is_private ? 'Закрытая задача' : task.title}${task.scheduled_at ? ` — ${new Date(task.scheduled_at).toLocaleString('ru-RU', { timeZone: profile.timezone })}` : ''}${task.ai_tip && !task.is_private ? `\n  Первый шаг: ${task.ai_tip}` : ''}`).join('\n')}` : 'Не получилось выделить название задачи. Напиши, что именно нужно сделать.';
  } else if (action.action === 'list_tasks') {
    const query = String(action.query || '').toLocaleLowerCase('ru');
    const statusFilter = ['open', 'done', 'all'].includes(action.status_filter) ? action.status_filter : 'open';
    const dateFilter = ['today', 'week', 'overdue', 'unscheduled'].includes(action.date_filter) ? action.date_filter : 'all';
    const todayKey = localDateKey(new Date(), profile.timezone);
    const todayStart = localDateTimeToUtc(todayKey, '00:00', profile.timezone).getTime();
    const tomorrowStart = localDateTimeToUtc(addLocalDays(todayKey, 1), '00:00', profile.timezone).getTime();
    const weekEnd = localDateTimeToUtc(addLocalDays(todayKey, 7), '00:00', profile.timezone).getTime();
    const selected = tasks.filter(task => {
      if (statusFilter !== 'all' && task.status !== statusFilter) return false;
      const scheduled = task.scheduled_at ? new Date(task.scheduled_at).getTime() : null;
      const deadline = task.deadline_at ? new Date(task.deadline_at).getTime() : null;
      if (dateFilter === 'today' && !([scheduled, deadline].some(value => value !== null && value >= todayStart && value < tomorrowStart))) return false;
      if (dateFilter === 'week' && !([scheduled, deadline].some(value => value !== null && value >= todayStart && value < weekEnd))) return false;
      if (dateFilter === 'overdue' && !(task.status === 'open' && [scheduled, deadline].some(value => value !== null && value < Date.now()))) return false;
      if (dateFilter === 'unscheduled' && scheduled !== null) return false;
      return !query || `${task.title} ${task.notes} ${task.project}`.toLocaleLowerCase('ru').includes(query);
    });
    answer = formatTaskList(selected, profile);
  } else if (action.action === 'search') {
    const query = String(action.query || messageText).toLocaleLowerCase('ru');
    const selected = tasks.filter(task => `${task.title} ${task.notes} ${task.project} ${task.solution_notes}`.toLocaleLowerCase('ru').includes(query) || query.split(/\s+/).some(word => word.length > 3 && `${task.title} ${task.notes} ${task.project} ${task.solution_notes}`.toLocaleLowerCase('ru').includes(word)));
    answer = selected.length ? `Нашёл:\n${formatTaskList(selected, profile)}` : 'По этому запросу задач не нашёл.';
  } else if (['complete_task', 'reschedule_task', 'update_task', 'delete_task'].includes(action.action)) {
    const task = findTaskMatch(tasks, action);
    if (!task) answer = `Не смог однозначно определить задачу «${action.task_query || ''}». Напиши её название точнее. Активные задачи:\n${formatTaskList(openTasks, profile)}`;
    else if (action.action === 'delete_task') {
      await addEvent(user.id, task.id, 'pending_delete', { task_id: task.id, title: task.title, requested_at: new Date().toISOString() });
      answer = `Удалить задачу «${task.is_private ? 'Закрытая задача' : task.title}»? Ответь «да, удалить» для подтверждения.`;
    } else if (action.action === 'complete_task') {
      if (task.status === 'done') answer = `«${task.title}» уже отмечена выполненной.`;
      else {
        await updateRow('tasks', user.id, task.id, { status: 'done', completed_at: new Date().toISOString(), reminder_sent_at: new Date().toISOString() });
        await addEvent(user.id, task.id, 'completed', { source: 'telegram_agent' });
        let nextTask = null;
        if (task.recurrence) {
          const nextAt = nextOccurrence(task, profile.timezone);
          if (nextAt) { nextTask = await insertRow('tasks', { ...task, telegram_id: user.id, status: 'open', scheduled_at: nextAt, deadline_at: null, actual_minutes: null, completed_at: null, started_at: null, reminder_sent_at: null, postponed_count: 0, steps: (task.steps || []).map((step, index) => ({ ...step, id: `${Date.now()}-${index}`, done: false, scheduled_at: null })) }); await addEvent(user.id, nextTask.id, 'recurrence_created', { source_task_id: task.id, scheduled_at: nextAt }); }
        }
        answer = `Отметил выполненной: ${task.title}.${nextTask ? ` Следующее повторение — ${new Date(nextTask.scheduled_at).toLocaleString('ru-RU', { timeZone: profile.timezone })}.` : ''}`;
      }
    } else if (action.action === 'reschedule_task') {
      const scheduledAt = action.updates?.scheduled_at || action.task?.scheduled_at;
      if (!scheduledAt || Number.isNaN(new Date(scheduledAt).getTime())) answer = `На какое точное время перенести «${task.title}»? Например: «перенеси на завтра в 15:00».`;
      else { await updateRow('tasks', user.id, task.id, { scheduled_at: new Date(scheduledAt).toISOString(), reminder_sent_at: null, postponed_count: (task.postponed_count || 0) + 1 }); await addEvent(user.id, task.id, 'postponed', { from: task.scheduled_at, to: scheduledAt, reason: 'Перенос через Telegram агента' }); answer = `Перенёс «${task.title}» на ${new Date(scheduledAt).toLocaleString('ru-RU', { timeZone: profile.timezone })}.`; }
    } else {
      const patch = action.updates || {};
      const allowed = ['title', 'notes', 'scheduled_at', 'deadline_at', 'estimated_minutes', 'priority', 'project', 'context', 'is_private'];
      const safe = Object.fromEntries(Object.entries(patch).filter(([key]) => allowed.includes(key)));
      if (safe.scheduled_at && Number.isNaN(new Date(safe.scheduled_at).getTime())) delete safe.scheduled_at;
      if (safe.deadline_at && Number.isNaN(new Date(safe.deadline_at).getTime())) delete safe.deadline_at;
      if (!Object.keys(safe).length) answer = `Что именно изменить у задачи «${task.title}»?`;
      else { const validated = sanitizeTaskInput({ ...task, ...safe }, profile, task); await updateRow('tasks', user.id, task.id, validated); await addEvent(user.id, task.id, 'edited', { fields: Object.keys(safe), source: 'telegram_agent' }); answer = `Обновил задачу «${safe.title || task.title}».`; }
    }
  } else if (action.action === 'save_memory') {
    const key = String(action.memory?.key || '').trim().slice(0, 120); const value = String(action.memory?.value || '').trim().slice(0, 1000);
    if (!key || !value) answer = 'Что именно запомнить? Сформулируй как факт или предпочтение.';
    else {
      const existing = memories.find(item => item.key.toLocaleLowerCase('ru') === key.toLocaleLowerCase('ru'));
      if (existing) await updateRow('memories', user.id, existing.id, { value });
      else await insertRow('memories', { telegram_id: user.id, key, value, category: 'personal' });
      answer = `Запомнил: ${key} — ${value}`;
    }
  } else if (action.action === 'list_memories') {
    answer = memories.length ? `Что я запомнил:\n${memories.slice(0, 30).map(item => `• ${item.key}: ${item.value}`).join('\n')}` : 'Пока нет сохранённых фактов. Можешь написать: «Запомни, что…».';
  } else if (action.action === 'forget_memory') {
    const query = String(action.memory_query || action.memory?.key || '').toLocaleLowerCase('ru').trim();
    const matches = memories.filter(item => `${item.key} ${item.value}`.toLocaleLowerCase('ru').includes(query));
    if (!query || !matches.length) answer = 'Не нашёл, что именно забыть. Напиши, например: «забудь мой график работы».';
    else if (matches.length > 1) answer = `Нашёл несколько записей. Уточни, какую забыть:\n${matches.slice(0, 8).map(item => `• ${item.key}`).join('\n')}`;
    else { await deleteRow('memories', user.id, matches[0].id); answer = `Забыл запись «${matches[0].key}».`; }
  } else if (action.action === 'save_note') {
    const note = String(action.note || messageText).trim().slice(0, 4000);
    await insertRow('inbox', { telegram_id: user.id, raw_text: note, triage: {}, status: 'new' });
    answer = action.reply || 'Сохранил как заметку во входящих.';
  } else if (action.action === 'export_data') {
    await sendJsonExport(chatId, { exported_at: new Date().toISOString(), ...await userData(user.id) });
    answer = 'Готово: отправил полный JSON-экспорт в этот чат.';
  } else if (action.action === 'delete_account') {
    await addEvent(user.id, null, 'pending_account_delete', { requested_at: new Date().toISOString() });
    answer = 'Удалить все задачи, заметки, воспоминания и настройки без возможности восстановления? Если уверен, ответь точно: «подтверждаю удаление всех данных». Запрос действует 15 минут.';
  } else if (action.action === 'set_preference') {
    const allowed = ['timezone', 'workday_start', 'workday_end', 'quiet_start', 'quiet_end', 'daily_capacity_minutes', 'buffer_minutes', 'preferred_focus_minutes', 'hint_style', 'reminders_enabled', 'morning_review_time', 'evening_review_time'];
    const patch = Object.fromEntries(Object.entries(action.preference_patch || {}).filter(([key]) => allowed.includes(key)));
    if (!Object.keys(patch).length) answer = 'Не понял, какое предпочтение нужно изменить. Например: «мои тихие часы с 23:00 до 08:00».';
    else { await updateProfile(user.id, patch); answer = action.reply || 'Сохранил настройку.'; }
  } else if (action.action === 'help') {
    answer = 'Пиши обычным языком: «завтра позвонить маме», «покажи задачи на неделю», «перенеси тренировку на субботу», «я закончил отчёт», «запомни, что по утрам я продуктивнее». Я сохраню и обновлю данные.';
  }
  answer ||= 'Понял. Чем помочь с этим?';
  await addEvent(user.id, null, 'chat_assistant', { text: answer.slice(0, 4000) });
  return answer;
}

async function applyDayAvailability(user, profile, review, messageText) {
  const today = localDateKey(new Date(), profile.timezone || 'Europe/Minsk');
  const tasks = await listRows('tasks', user.id, { all: false, limit: 1000 });
  const todayTasks = tasks.filter(task => !task.scheduled_at || localDateKey(new Date(task.scheduled_at), profile.timezone) === today);
  const lower = messageText.toLocaleLowerCase('ru');
  const related = /смогу|успею|не успе|сделаю|выполню|нет времени|сегодня|планы|задач|перенес|отлож|готово|свобод/i.test(lower) || todayTasks.some(task => !task.is_private && task.title.toLocaleLowerCase('ru').split(/\s+/).some(word => word.length > 4 && lower.includes(word)));
  if (!related || FINANCE_HINT.test(messageText)) return null;
  let parsed = await understandDayAvailability(messageText, { today, timezone: profile.timezone, tasks: todayTasks.map(task => ({ id: task.id, title: task.is_private ? 'Закрытая задача' : task.title, scheduled_at: task.scheduled_at, estimated_minutes: task.estimated_minutes })) });
  if (!parsed) {
    const allYes = /успею всё|смогу всё|всё сделаю|все задачи сделаю/i.test(lower);
    const allNo = /не успею (?:ничего|ничего из|всё|все)|не смогу (?:ничего|всё|все)/i.test(lower);
    const decisions = todayTasks.flatMap(task => {
      const words = task.is_private ? [] : task.title.toLocaleLowerCase('ru').split(/\s+/).filter(word => word.length > 4);
      const matched = words.find(word => lower.includes(word));
      if (!allYes && !allNo && !matched) return [];
      const position = matched ? lower.indexOf(matched) : 0;
      const nearby = lower.slice(Math.max(0, position - 35), Math.min(lower.length, position + (matched?.length || 0) + 60));
      const decision = allNo || /не смогу|не успею|не получится|не могу|не буду/.test(nearby) ? 'cannot_do' : /готово|уже сделал|выполнил|завершил/.test(nearby) ? 'done' : 'can_do';
      return [{ task_id: task.id, decision, scheduled_at: null, reason: 'Ответ на утренний план' }];
    });
    parsed = { decisions, reply: '' };
  }
  if (!parsed.decisions.length) return parsed.reply ? `Не совсем понял, какие дела ты имеешь в виду. Можешь назвать задачу из списка или написать «успею всё» / «не успею …»?` : null;
  const changed = [];
  for (const decision of parsed.decisions) {
    const task = todayTasks.find(item => item.id === decision.task_id); if (!task) continue;
    if (decision.decision === 'can_do') {
      await addEvent(user.id, task.id, 'availability_confirmed', { day_key: today, response: messageText.slice(0, 500) });
      changed.push(`✓ ${task.is_private ? 'Закрытая задача' : task.title} — оставил в плане`);
    } else if (decision.decision === 'done') {
      await updateRow('tasks', user.id, task.id, { status: 'done', completed_at: new Date().toISOString(), reminder_sent_at: new Date().toISOString() });
      await addEvent(user.id, task.id, 'completed', { source: 'daily_plan_reply', day_key: today });
      changed.push(`✓ ${task.is_private ? 'Закрытая задача' : task.title} — отметил выполненным`);
    } else {
      const scheduledAt = decision.decision === 'reschedule' ? decision.scheduled_at : null;
      await updateRow('tasks', user.id, task.id, { scheduled_at: scheduledAt, reminder_sent_at: null, postponed_count: Number(task.postponed_count || 0) + 1, steps: (task.steps || []).map(step => ({ ...step, scheduled_at: null })) });
      await addEvent(user.id, task.id, 'postponed', { from: task.scheduled_at, to: scheduledAt, reason: decision.reason || 'Пользователь не успевает выполнить задачу сегодня.', source: 'daily_plan_reply' });
      changed.push(`↪ ${task.is_private ? 'Закрытая задача' : task.title}${scheduledAt ? ` — перенёс на ${new Date(scheduledAt).toLocaleString('ru-RU', { timeZone: profile.timezone })}` : ' — снял с плана на сегодня'}`);
    }
  }
  if (!changed.length) return null;
  const reply = `Понял, обновил план:\n${changed.join('\n')}${changed.some(line => line.includes('снял с плана')) ? '\n\nЕсли знаешь, когда вернуться к этим делам, просто напиши новый день или время.' : ''}`;
  await updateRow('reviews', user.id, review.id, { response: messageText.slice(0, 2000) });
  await addEvent(user.id, null, 'daily_plan_response', { day_key: today, response: messageText.slice(0, 1000), decisions: parsed.decisions.map(({ task_id, decision }) => ({ task_id, decision })) });
  return reply;
}

async function botMessage(update) {
  const message = update.message;
  if (!message?.from || !message.chat?.id || message.from.is_bot || !/^\d+$/.test(String(message.from.id || ''))) return;
  // IKredo stores private personal data. Never process or echo it in a group chat.
  if (message.chat.type !== 'private' || String(message.chat.id) !== String(message.from.id)) return;
  const user = { id: String(message.from.id), first_name: message.from.first_name || '', username: message.from.username || null };
  if (ALLOWED_TELEGRAM_IDS.size && !ALLOWED_TELEGRAM_IDS.has(user.id)) {
    await notifyUser(message.chat.id, `Доступ к IKredo не включён для этого аккаунта. Твой Telegram ID: ${user.id}. Попроси владельца добавить его в TELEGRAM_ALLOWED_USER_IDS.`);
    return;
  }
  const profile = await getProfile(user.id, user);
  const text = String(message.text || '').trim();
  if (message.photo?.length || message.document?.mime_type?.startsWith('image/')) { await handleReceipt(message, user, profile); return; }
  if (text.startsWith('/start')) {
    if (MINI_APP_ENABLED) {
      await setMiniAppMenuButton(message.chat.id);
      await notifyUser(message.chat.id, 'Обновил запуск Mini App. Открывай её кнопкой меню рядом с полем ввода или кнопкой под приветствием.', { remove_keyboard: true });
    }
    const markup = MINI_APP_ENABLED ? { inline_keyboard: [[{ text: 'Открыть IKredo', web_app: { url: MINI_APP_URL } }]] } : undefined;
    await notifyUser(message.chat.id, `Привет, ${user.first_name || 'Кредо'}! Я IKredo — твой персональный ИИ-агент. Просто пиши сюда мысли, планы, задачи и финансовые операции обычным языком. Я буду разбирать их и сохранять, а также помогу найти, изменить, перенести или завершить дело.${MINI_APP_ENABLED ? '\n\nMini App можно открыть кнопкой ниже.' : ''}\n\nПримеры:\n• Завтра в 10 позвонить маме\n• Покажи мои задачи на сегодня\n• Перенеси тренировку на субботу\n• Я закончил отчёт\n• Купил продукты за 28 BYN\n• Получил зарплату 1800 BYN\n• Запомни, что я лучше работаю утром\n\n/help — что я умею`, markup);
  } else if (text === '/myid') {
    await notifyUser(message.chat.id, `Твой Telegram ID: ${user.id}. Каждый аккаунт IKredo хранит свои задачи и финансы отдельно.`);
  } else if (text === '/today') {
    const tasks = await listRows('tasks', user.id, { all: false });
    const today = localDateKey(new Date(), profile.timezone);
    const list = tasks.filter(task => !task.scheduled_at || localDateKey(new Date(task.scheduled_at), profile.timezone) === today).slice(0, 10);
    await notifyUser(message.chat.id, list.length ? `План на сегодня:\n${list.map((task, i) => `${i + 1}. ${task.is_private ? '🔒 Закрытая задача' : task.title}${task.scheduled_at ? ` · ${new Date(task.scheduled_at).toLocaleTimeString('ru-RU', { timeZone: profile.timezone, hour: '2-digit', minute: '2-digit' })}` : ''}${!task.is_private && task.ai_tip ? `\n   Первый шаг: ${task.ai_tip}` : ''}`).join('\n')}` : 'На сегодня открытых задач нет. Хорошая возможность оставить день свободным.');
  } else if (text.startsWith('/inbox ')) {
    const raw = text.slice(7).trim();
    if (!raw) return notifyUser(message.chat.id, 'Напиши мысль после /inbox.');
    const item = await insertRow('inbox', { telegram_id: user.id, raw_text: raw, triage: {}, status: 'new' });
    await notifyUser(message.chat.id, `Сохранил во входящих (ID ${item.id.slice(0, 8)}). Разберём позже в Mini App.`);
  } else if (text === '/plan') {
    const tasks = await listRows('tasks', user.id, { all: false });
    const { placements } = scheduleUnplanned(tasks, profile, localDateKey(new Date(), profile.timezone), 5);
    for (const item of placements) await updateRow('tasks', user.id, item.id, { scheduled_at: item.scheduled_at, steps: item.steps || [] });
    const updated = await listRows('tasks', user.id, { all: false });
    const plan = dailyPlan(updated, profile, localDateKey(new Date(), profile.timezone));
    await notifyUser(message.chat.id, `Расставил по календарю ${placements.length} задач на неделю.${plan.warning ? `\n\n${plan.warning}` : ''}\nОткрой Mini App, чтобы посмотреть свободные окна.`);
  } else if (text.startsWith('/add ')) {
    const [title, dateText] = text.slice(5).split('|').map(value => value?.trim());
    let scheduled_at = null;
    if (dateText) {
      const match = dateText.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})$/);
      if (!match) return notifyUser(message.chat.id, 'Формат времени: /add задача | 2026-12-10 18:30');
      scheduled_at = localDateTimeToUtc(match[1], `${String(match[2]).padStart(2, '0')}:${match[3]}`, profile.timezone).toISOString();
    }
    try { const task = await createTask(user, { title, scheduled_at }, profile); await notifyUser(message.chat.id, `Добавил: ${task.is_private ? 'Закрытая задача' : task.title}\n\n${task.ai_tip}`); }
    catch (error) { await notifyUser(message.chat.id, error.message); }
  } else if (text.startsWith('/reflect ')) {
    const note = text.slice(9).trim();
    const today = localDateKey(new Date(), profile.timezone);
    const rows = await listRows('reviews', user.id, { limit: 50 });
    const review = rows.find(row => row.day_key === today && row.kind === 'evening');
    if (review && !review.response) await updateRow('reviews', user.id, review.id, { response: note });
    await addEvent(user.id, null, 'reflection', { note, day_key: today });
    const adapted = review && !review.response ? await adaptPlanForTomorrow(user.id, profile) : null;
    await notifyUser(message.chat.id, adapted ? `Записал. На завтра перенёс ${adapted.carried_count} незавершённых дел, в расписание поставил ${adapted.scheduled_count}.` : 'Записал в вечерний обзор. Учту это в планировании.');
  } else if (text === '/help') {
    await notifyUser(message.chat.id, 'Просто пиши мне обычными сообщениями. Задачи, заметки, личные факты и финансовые записи будут сохраняться отдельно для твоего Telegram-аккаунта. Можно присылать фото чеков, записывать доходы и расходы, смотреть сводки, задавать бюджеты и цели накоплений. Удаление задачи и аккаунта требует отдельного подтверждения.\n\nПримеры:\n«Завтра купить корм»\n«Какие задачи просрочены?»\n«Купил продукты за 28 BYN»\n«Получил зарплату 1800 BYN»\n«Сколько потратил за этот месяц?»\n«Бюджет на кафе 150 BYN в месяц»\n«Хочу накопить 3000 BYN на отпуск»\n«Стоит ли сейчас покупать новый телефон за 1200 BYN?»\n\nКоманды: /myid, /today, /plan, /add, /inbox, /reflect.');
  } else if (text && !text.startsWith('/')) {
    const pendingEvents = await listRows('events', user.id, { limit: 40 });
    const pendingAccountDelete = pendingEvents.find(event => event.type === 'pending_account_delete' && Date.now() - new Date(event.details?.requested_at || event.created_at).getTime() < 15 * 60_000);
    if (pendingAccountDelete && /^подтверждаю удаление всех данных$/i.test(text.trim())) {
      await deleteUser(user.id);
      await notifyUser(message.chat.id, 'Удалил все твои данные из IKredo. Чтобы начать заново, отправь /start.');
      return;
    }
    const pendingDelete = pendingEvents.find(event => event.type === 'pending_delete' && !pendingEvents.some(used => used.type === 'delete_confirmation_used' && used.task_id === event.task_id && new Date(used.created_at) > new Date(event.created_at)) && Date.now() - new Date(event.details?.requested_at || event.created_at).getTime() < 15 * 60_000);
    if (pendingDelete && /^(да|да, удалить|подтверждаю|удаляй)$/i.test(text.trim())) {
      const taskId = pendingDelete.details?.task_id || pendingDelete.task_id;
      const target = taskId ? await findRow('tasks', user.id, taskId) : null;
      if (target) { await deleteRow('tasks', user.id, target.id); await addEvent(user.id, target.id, 'deleted', { title: target.is_private ? '[private]' : target.title, source: 'telegram_agent' }); await notifyUser(message.chat.id, `Удалил задачу «${target.is_private ? 'Закрытая задача' : target.title}».`); }
      else await notifyUser(message.chat.id, 'Эта задача уже удалена или не найдена.');
      await addEvent(user.id, taskId, 'delete_confirmation_used', {});
    } else {
      const today = localDateKey(new Date(), profile.timezone);
      const reviews = await listRows('reviews', user.id, { limit: 50 });
      const pendingMorningReview = reviews.find(row => row.day_key === today && row.kind === 'morning' && !row.response);
      const pendingReview = reviews.find(row => row.day_key === today && row.kind === 'evening' && !row.response);
      const availabilityReply = pendingMorningReview ? await applyDayAvailability(user, profile, pendingMorningReview, text) : null;
      if (availabilityReply) {
        await notifyUser(message.chat.id, availabilityReply);
      } else if (pendingReview && /^(итог|отчёт|рефлексия)[: ]/i.test(text)) {
        await updateRow('reviews', user.id, pendingReview.id, { response: text.slice(0, 2000) });
        const adapted = await adaptPlanForTomorrow(user.id, profile);
        await addEvent(user.id, null, 'reflection', { response: text.slice(0, 2000), day_key: today });
        await notifyUser(message.chat.id, `Сохранил вечерний вывод. На завтра перенёс ${adapted.carried_count} незавершённых дел, в расписание поставил ${adapted.scheduled_count}.`);
      } else {
        const answer = FINANCE_HINT.test(text) ? await financeTextReply(user, message.chat.id, text, profile) : await agentReply(user, message.chat.id, text, profile);
        await notifyUser(message.chat.id, answer);
      }
    }
  }
}

export async function processTelegramUpdate(update) {
  return botMessage(update);
}

async function startBot() {
  if (!BOT_TOKEN) return;
  try {
    const webhook = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getWebhookInfo`).then(response => response.json());
    if (webhook.result?.url) { console.warn('Telegram polling paused: this bot has a webhook. Remove it manually before local polling.'); return; }
  } catch (error) { console.warn('Could not inspect Telegram webhook; polling paused:', error.message); return; }
  console.log('Telegram polling enabled. Send /start to IKredo.');
  while (true) {
    try {
      const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${botOffset}&timeout=25&allowed_updates=%5B%22message%22%5D`);
      const data = await response.json();
      if (!data.ok) throw new Error(data.description || 'Telegram polling failed.');
      for (const update of data.result || []) { botOffset = update.update_id + 1; try { await botMessage(update); } catch (error) { console.error('Bot update failed:', error.message); if (update.message?.chat?.id) { try { await notifyUser(update.message.chat.id, 'Не получилось обработать сообщение из-за ошибки хранилища или сервиса. Проверь настройки и попробуй ещё раз.'); } catch {} } } }
    } catch (error) { console.error('Telegram polling error:', error.message); await new Promise(resolve => setTimeout(resolve, 3000)); }
  }
}

async function runReminderScheduler() {
  if (!BOT_TOKEN || reminderScanBusy) return;
  reminderScanBusy = true;
  try {
    const profiles = await listProfiles();
    const now = new Date();
    for (const profile of profiles) {
      if (!profile.reminders_enabled) continue;
      const userId = String(profile.telegram_id);
      const tasks = await listRows('tasks', userId, { all: false, limit: 1000 });
      if (!isQuietNow(profile, now)) {
        const due = tasks.filter(task => task.scheduled_at && !task.reminder_sent_at && new Date(task.scheduled_at) <= now && !((task.dependency_ids || []).some(id => tasks.some(dep => dep.id === id && dep.status !== 'done'))));
        for (const task of due.slice(0, 5)) {
          const title = task.is_private ? '🔒 Закрытая задача' : task.title;
          const context = !task.is_private && task.context ? ` · ${task.context}` : '';
          await notifyUser(userId, `⏰ Пора: ${title}${!task.is_private && task.estimated_minutes ? ` · ${task.estimated_minutes} мин` : ''}${context}\n\nБлижайший шаг: ${task.is_private ? 'Открой IKredo и разблокируй приватную задачу.' : task.ai_tip || simpleTip(task.title, task.notes)}`);
          await updateRow('tasks', userId, task.id, { reminder_sent_at: new Date().toISOString() });
        }
      }
      const dayKey = localDateKey(now, profile.timezone);
      for (const [kind, time] of [['morning', profile.morning_review_time], ['evening', profile.evening_review_time]]) {
        if (isQuietNow(profile, now) || !time || !atReviewTime(now, time, profile) || await hasReview(userId, dayKey, kind)) continue;
        const content = await makeReview(profile, tasks, kind);
        const review = await insertRow('reviews', { telegram_id: userId, day_key: dayKey, kind, content, response: '' });
        await notifyUser(userId, content);
        await addEvent(userId, null, 'review_sent', { review_id: review.id, kind, day_key: dayKey });
      }
    }
  } catch (error) { console.warn('Reminder/review scheduler error:', error.message); }
  finally { reminderScanBusy = false; }
}

async function buildBootstrap(user) {
  const profile = await getProfile(user.id, user);
  const [rawTasks, inbox, events, checkins] = await Promise.all(['tasks', 'inbox', 'events', 'checkins'].map(table => listRows(table, user.id, { all: true, limit: 1000 })));
  const tasks = await withRisk(rawTasks, profile);
  const dayKey = localDateKey(new Date(), profile.timezone);
  const schedule = Array.from({ length: 7 }, (_, index) => dailyPlan(rawTasks, profile, addLocalDays(dayKey, index)));
  const insights = await weeklyInsights(user.id, rawTasks, events, checkins, profile);
  const checkin = checkins.find(row => row.day_key === dayKey) || null;
  const suggestions = chooseTask(rawTasks, profile, Number(profile.preferred_focus_minutes) || 25, Number(profile.energy_level) || 3);
  return { profile, tasks, inbox: inbox.filter(item => item.status !== 'converted' && item.status !== 'archived'), schedule, insights, checkin, suggestions, mode: isSupabase ? 'supabase' : 'local' };
}

export async function apiHandler(req, res, url, user) {
  const id = user.id;
  const profile = await getProfile(id, user);
  const route = url.pathname;
  if (req.method === 'GET' && route === '/api/bootstrap') return sendJson(res, 200, await buildBootstrap(user));
  if (req.method === 'GET' && route === '/api/finance') {
    const period = ['week', 'year', 'all'].includes(url.searchParams.get('period')) ? url.searchParams.get('period') : 'month';
    const snapshot = await financialSnapshot(id, profile, period);
    return sendJson(res, 200, { currency: snapshot.currency, income: snapshot.income, expenses: snapshot.expenses, expensesByCategory: snapshot.expensesByCategory, selected: snapshot.selected.slice(0, 100), transactions: snapshot.transactions, budgets: snapshot.budgets, goals: snapshot.goals, today: snapshot.today });
  }
  if (req.method === 'POST' && route === '/api/finance/transactions') {
    const input = await requestJson(req); const amount = Number(input.amount); const type = input.type;
    const currency = String(input.currency || profile.financial_currency || 'BYN').toUpperCase();
    if (!['income', 'expense'].includes(type)) return sendJson(res, 400, { error: 'Выбери доход или расход.' });
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) return sendJson(res, 400, { error: 'Укажи корректную сумму.' });
    if (!/^[A-Z]{3}$/.test(currency)) return sendJson(res, 400, { error: 'Проверь код валюты.' });
    let occurredAt = new Date().toISOString();
    if (input.occurred_at) {
      const rawDate = String(input.occurred_at);
      const local = rawDate.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?$/);
      const parsed = local ? localDateTimeToUtc(local[1], local[2] || '12:00', profile.timezone).toISOString() : new Date(rawDate).toISOString();
      if (Number.isNaN(Date.parse(parsed))) return sendJson(res, 400, { error: 'Проверь дату операции.' });
      occurredAt = parsed;
    }
    const row = await insertRow('financial_transactions', { telegram_id: id, type, amount: Number(amount.toFixed(2)), currency, category: String(input.category || 'other').trim().slice(0, 40) || 'other', description: String(input.description || '').trim().slice(0, 500), occurred_at: occurredAt, source: 'mini_app' });
    await addEvent(id, null, 'finance_transaction_recorded', { transaction_id: row.id, type, amount: row.amount, currency, category: row.category, source: 'mini_app' });
    return sendJson(res, 201, { transaction: row });
  }
  if (req.method === 'POST' && route === '/api/finance/budgets') {
    const input = await requestJson(req); const category = String(input.category || '').trim().slice(0, 40); const amount = Number(input.amount); const currency = String(input.currency || profile.financial_currency || 'BYN').toUpperCase();
    if (!category || !Number.isFinite(amount) || amount <= 0 || amount > 1e9 || !/^[A-Z]{3}$/.test(currency)) return sendJson(res, 400, { error: 'Укажи категорию, сумму и корректную валюту.' });
    const rows = await listRows('financial_budgets', id, { limit: 200 });
    const existing = rows.find(row => row.active !== false && row.category.toLowerCase() === category.toLowerCase() && row.currency === currency);
    const budget = existing ? await updateRow('financial_budgets', id, existing.id, { amount, period: 'month', active: true }) : await insertRow('financial_budgets', { telegram_id: id, category, amount, currency, period: 'month', active: true });
    return sendJson(res, 200, { budget });
  }
  if (req.method === 'POST' && route === '/api/finance/goals') {
    const input = await requestJson(req); const name = String(input.name || '').trim().slice(0, 120); const target = Number(input.target_amount); const currency = String(input.currency || profile.financial_currency || 'BYN').toUpperCase();
    if (!name || !Number.isFinite(target) || target <= 0 || target > 1e9 || !/^[A-Z]{3}$/.test(currency)) return sendJson(res, 400, { error: 'Укажи название цели, сумму и корректную валюту.' });
    const goal = await insertRow('financial_goals', { telegram_id: id, name, target_amount: target, current_amount: 0, currency, status: 'active' });
    return sendJson(res, 201, { goal });
  }
  if (req.method === 'GET' && route === '/api/tasks') {
    const tasks = await listRows('tasks', id, { all: url.searchParams.get('all') !== '0', limit: 1000 });
    return sendJson(res, 200, { tasks: await withRisk(tasks, profile) });
  }
  if (req.method === 'POST' && route === '/api/tasks') {
    const task = await createTask(user, await requestJson(req), profile);
    return sendJson(res, 201, { task, ai: AI_CONFIGURED ? 'configured' : 'local-fallback' });
  }
  if (req.method === 'POST' && route === '/api/planner/plan') {
    const tasks = await listRows('tasks', id, { all: false, limit: 1000 });
    const plan = scheduleUnplanned(tasks, profile, localDateKey(new Date(), profile.timezone), 7);
    for (const placement of plan.placements) {
      await updateRow('tasks', id, placement.id, { scheduled_at: placement.scheduled_at, ...(placement.steps ? { steps: placement.steps } : {}) });
      await addEvent(id, placement.id, 'scheduled', { schedule_blocks: placement.schedule_blocks });
    }
    return sendJson(res, 200, { ...plan, tasks: await withRisk(await listRows('tasks', id, { all: false }), profile) });
  }
  if (req.method === 'POST' && route === '/api/planner/suggest') {
    const input = await requestJson(req);
    const minutes = Math.max(5, Math.min(240, Number(input.minutes) || profile.preferred_focus_minutes || 25));
    const energy = Math.max(1, Math.min(5, Number(input.energy) || profile.energy_level || 3));
    const tasks = await listRows('tasks', id, { all: false, limit: 1000 });
    return sendJson(res, 200, { tasks: chooseTask(tasks, profile, minutes, energy) });
  }
  if (req.method === 'POST' && route === '/api/checkin') return sendJson(res, 200, await addCheckin(id, await requestJson(req), profile));
  if (req.method === 'GET' && route === '/api/settings') return sendJson(res, 200, { profile });
  if (req.method === 'PUT' && route === '/api/settings') {
    const input = await requestJson(req);
    const ranges = { daily_capacity_minutes: [60, 900], buffer_minutes: [0, 60], preferred_focus_minutes: [5, 120], energy_level: [1, 5], mood_level: [1, 5] };
    for (const [field, [min, max]] of Object.entries(ranges)) if (input[field] !== undefined) input[field] = Math.min(max, Math.max(min, Number(input[field]) || min));
    const saved = await updateProfile(id, input);
    return sendJson(res, 200, { profile: saved });
  }
  if (req.method === 'GET' && route === '/api/insights') {
    const [tasks, events, checkins] = await Promise.all(['tasks', 'events', 'checkins'].map(table => listRows(table, id, { all: true, limit: 5000 })));
    return sendJson(res, 200, await weeklyInsights(id, tasks, events, checkins, profile));
  }
  if (req.method === 'POST' && route === '/api/review') {
    const input = await requestJson(req); const kind = input.kind === 'evening' ? 'evening' : 'morning';
    const tasks = await listRows('tasks', id, { all: true, limit: 1000 }); const dayKey = localDateKey(new Date(), profile.timezone);
    const content = await makeReview(profile, tasks, kind);
    const old = (await listRows('reviews', id, { limit: 100 })).find(row => row.day_key === dayKey && row.kind === kind);
    const review = old ? await updateRow('reviews', id, old.id, { content }) : await insertRow('reviews', { telegram_id: id, day_key: dayKey, kind, content, response: '' });
    return sendJson(res, 200, { review });
  }
  if (req.method === 'POST' && route === '/api/review/respond') {
    const input = await requestJson(req);
    const review = await findRow('reviews', id, String(input.review_id || ''));
    if (!review) return sendJson(res, 404, { error: 'Обзор не найден.' });
    const saved = await updateRow('reviews', id, review.id, { response: String(input.response || '').slice(0, 2000) });
    await addEvent(id, null, 'reflection', { response: saved.response, day_key: review.day_key });
    const adapted = review.kind === 'evening' && !review.response ? await adaptPlanForTomorrow(id, profile) : null;
    return sendJson(res, 200, { review: saved, adapted });
  }
  if (req.method === 'GET' && route === '/api/search') {
    const query = String(url.searchParams.get('q') || '').trim();
    if (!query) return sendJson(res, 200, { results: [] });
    const terms = await naturalSearchTerms(query);
    const tasks = await listRows('tasks', id, { all: true, limit: 5000 });
    const results = tasks.map(task => {
      const haystack = [task.title, task.notes, task.solution_notes, task.project, task.context, ...(task.success_criteria || []), ...(task.steps || []).map(step => step.title)].join(' ').toLowerCase();
      const score = terms.reduce((sum, term) => sum + (haystack.includes(term.toLowerCase()) ? 1 : 0), 0);
      return { ...task, search_score: score };
    }).filter(row => row.search_score > 0).sort((a, b) => b.search_score - a.search_score).slice(0, 30);
    return sendJson(res, 200, { terms, results });
  }
  if (req.method === 'GET' && route === '/api/export') {
    const backup = await userData(id);
    return sendJson(res, 200, { exported_at: new Date().toISOString(), app: 'IKredo', version: 2, ...backup });
  }
  if (req.method === 'DELETE' && route === '/api/account') {
    const input = await requestJson(req);
    if (input.confirm !== 'УДАЛИТЬ') return sendJson(res, 400, { error: 'Для удаления введи УДАЛИТЬ.' });
    await deleteUser(id);
    return sendJson(res, 200, { deleted: true });
  }
  const inboxMatch = route.match(/^\/api\/inbox\/([\w-]+)(?:\/(triage|convert))?$/);
  if (req.method === 'POST' && route === '/api/inbox') {
    const input = await requestJson(req); const rawText = String(input.raw_text || '').trim().slice(0, 4000);
    if (!rawText) return sendJson(res, 400, { error: 'Сохрани хотя бы одну мысль.' });
    return sendJson(res, 201, { item: await insertRow('inbox', { telegram_id: id, raw_text: rawText, triage: {}, status: 'new' }) });
  }
  if (inboxMatch && inboxMatch[2] === 'triage' && req.method === 'POST') {
    const item = await findRow('inbox', id, inboxMatch[1]); if (!item) return sendJson(res, 404, { error: 'Запись не найдена.' });
    const knownProjects = [...new Set((await listRows('tasks', id, { all: true })).map(task => task.project).filter(Boolean))];
    const triage = await triageNote(item.raw_text, knownProjects);
    const saved = await updateRow('inbox', id, item.id, { triage, status: 'triaged' });
    return sendJson(res, 200, { item: saved, triage });
  }
  if (inboxMatch && inboxMatch[2] === 'convert' && req.method === 'POST') {
    const item = await findRow('inbox', id, inboxMatch[1]); if (!item) return sendJson(res, 404, { error: 'Запись не найдена.' });
    const triage = item.triage || {};
    const task = await createTask(user, { ...(triage.title ? triage : { title: item.raw_text, notes: item.raw_text }), ...(await requestJson(req)) }, profile);
    await updateRow('inbox', id, item.id, { status: 'converted' });
    await addEvent(id, task.id, 'from_inbox', { inbox_id: item.id });
    return sendJson(res, 201, { task });
  }
  if (inboxMatch && req.method === 'DELETE') return sendJson(res, 200, { deleted: await deleteRow('inbox', id, inboxMatch[1]) });

  const taskRoute = route.match(/^\/api\/tasks\/([\w-]+)(?:\/(breakdown|stuck|postpone|steps\/([\w-]+)))?$/);
  if (taskRoute) {
    const task = await findRow('tasks', id, taskRoute[1]);
    if (!task) return sendJson(res, 404, { error: 'Задача не найдена.' });
    const action = taskRoute[2];
    if (req.method === 'POST' && action === 'breakdown') {
      const plan = await planTask({ title: task.title, notes: task.notes, estimated_minutes: task.estimated_minutes, energy_level: task.energy_required, hint_style: profile.hint_style, forceBreakdown: true });
      const updated = await updateRow('tasks', id, task.id, { steps: plan.steps, success_criteria: plan.success_criteria, ai_tip: plan.first_step, estimated_minutes: plan.estimate_minutes });
      await addEvent(id, task.id, 'breakdown_generated', { ai_generated: plan.ai_generated });
      return sendJson(res, 200, { task: updated, ai: plan.ai_generated ? 'configured' : 'local-fallback' });
    }
    if (req.method === 'POST' && action === 'stuck') return sendJson(res, 200, { help: await stuckHelp(task, profile.hint_style) });
    if (req.method === 'POST' && action === 'postpone') {
      const input = await requestJson(req); const nextTime = input.scheduled_at ? new Date(input.scheduled_at) : null;
      if (!nextTime || Number.isNaN(nextTime.getTime())) return sendJson(res, 400, { error: 'Выбери новое время.' });
      const reason = String(input.reason || '').trim().slice(0, 400);
      if (!reason) return sendJson(res, 400, { error: 'Укажи короткую причину переноса — так IKredo сможет улучшать план.' });
      const shift = task.scheduled_at ? nextTime.getTime() - new Date(task.scheduled_at).getTime() : 0;
      const steps = (task.steps || []).map(step => ({ ...step, scheduled_at: step.scheduled_at && shift ? new Date(new Date(step.scheduled_at).getTime() + shift).toISOString() : step.scheduled_at }));
      const updated = await updateRow('tasks', id, task.id, { scheduled_at: nextTime.toISOString(), steps, postponed_count: (task.postponed_count || 0) + 1, reminder_sent_at: null });
      await addEvent(id, task.id, 'postponed', { from: task.scheduled_at, to: nextTime.toISOString(), reason });
      return sendJson(res, 200, { task: updated });
    }
    if (req.method === 'PATCH' && action?.startsWith('steps/')) {
      const stepId = taskRoute[3]; const input = await requestJson(req);
      const steps = (task.steps || []).map(step => step.id === stepId ? { ...step, done: Boolean(input.done) } : step);
      const updated = await updateRow('tasks', id, task.id, { steps });
      await addEvent(id, task.id, 'step_updated', { step_id: stepId, done: Boolean(input.done) });
      return sendJson(res, 200, { task: updated });
    }
    if (req.method === 'PATCH' && !action) {
      const input = await requestJson(req);
      if (input.status === 'done') {
        const actual = Number(input.actual_minutes) || task.actual_minutes || null;
        const updated = await updateRow('tasks', id, task.id, { status: 'done', completed_at: new Date().toISOString(), actual_minutes: actual, solution_notes: String(input.solution_notes || task.solution_notes || '').slice(0, 4000) });
        await addEvent(id, task.id, 'completed', { actual_minutes: actual, estimated_minutes: task.estimated_minutes });
        if (actual && task.estimated_minutes) {
          const measured = Math.max(5, Math.min(120, Math.round(actual / 5) * 5));
          const preferred = Math.round(((Number(profile.preferred_focus_minutes) || 25) * 3 + measured) / 4);
          await updateProfile(id, { preferred_focus_minutes: preferred });
        }
        if (task.started_at) {
          const hour = Number(zonedParts(new Date(task.started_at), profile.timezone).hour);
          const hours = [...(profile.productive_hours || [])];
          const found = hours.find(item => Number(item.hour) === hour);
          if (found) found.samples = Number(found.samples || 0) + 1; else hours.push({ hour, samples: 1 });
          hours.sort((a, b) => Number(b.samples) - Number(a.samples));
          await updateProfile(id, { productive_hours: hours.slice(0, 24) });
        }
        let nextTask = null;
        if (task.recurrence) {
          const nextAt = nextOccurrence(task, profile.timezone);
          nextTask = await insertRow('tasks', { ...task, id: undefined, telegram_id: id, status: 'open', scheduled_at: nextAt, deadline_at: null, actual_minutes: null, completed_at: null, started_at: null, reminder_sent_at: null, postponed_count: 0, steps: (task.steps || []).map(step => ({ ...step, id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, done: false, scheduled_at: null })) });
          await addEvent(id, nextTask.id, 'recurrence_created', { source_task_id: task.id, scheduled_at: nextAt });
        }
        return sendJson(res, 200, { task: updated, next_task: nextTask });
      }
      if (input.status === 'open') return sendJson(res, 200, { task: await updateRow('tasks', id, task.id, { status: 'open', completed_at: null }) });
      if (input.started_at) {
        const updated = await updateRow('tasks', id, task.id, { started_at: new Date().toISOString() });
        await addEvent(id, task.id, 'focus_started', {}); return sendJson(res, 200, { task: updated });
      }
      const patch = sanitizeTaskInput(input, profile, task);
      if (patch.scheduled_at !== task.scheduled_at && task.steps?.length) patch.steps = task.steps.map(step => ({ ...step, scheduled_at: null }));
      if (patch.recurrence_text && input.recurrence === undefined) patch.recurrence = parseRecurrence(patch.recurrence_text, patch.scheduled_at, profile.timezone);
      const updated = await updateRow('tasks', id, task.id, patch);
      await addEvent(id, task.id, 'edited', { fields: Object.keys(input) });
      return sendJson(res, 200, { task: updated });
    }
    if (req.method === 'DELETE' && !action) {
      const deleted = await deleteRow('tasks', id, task.id); await addEvent(id, task.id, 'deleted', { title: task.is_private ? '[private]' : task.title });
      return sendJson(res, 200, { deleted });
    }
  }
  if (req.method === 'GET' && route === '/api/health') return sendJson(res, 200, { ok: true, mode: isSupabase ? 'supabase' : 'local', ai: AI_CONFIGURED ? 'configured' : 'fallback', bot: BOT_TOKEN ? 'configured' : 'off' });
  return sendJson(res, 404, { error: 'Маршрут не найден.' });
}

function serveStatic(res, pathname) {
  const base = path.join(ROOT, 'local', 'public');
  let relative;
  try { relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); }
  catch { return sendJson(res, 400, { error: 'Invalid path.' }); }
  const target = path.resolve(base, relative);
  if (target !== path.join(base, 'index.html') && !target.startsWith(base + path.sep)) return sendJson(res, 403, { error: 'Forbidden.' });
  if (!existsSync(target)) return sendJson(res, 404, { error: 'Not found.' });
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
  try { res.writeHead(200, { 'content-type': types[path.extname(target)] || 'application/octet-stream', 'cache-control': 'no-cache' }); createReadStream(target).pipe(res); }
  catch { sendJson(res, 404, { error: 'Not found.' }); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/api/health' && req.method === 'GET') return sendJson(res, 200, { ok: true, mode: isSupabase ? 'supabase' : 'local', ai: AI_CONFIGURED ? 'configured' : 'fallback', bot: BOT_TOKEN ? 'configured' : 'off' });
  if (url.pathname.startsWith('/api/')) {
    const user = identify(req, url);
    if (user?.auth_error) return sendJson(res, user.auth_error === 'bot_token_missing' ? 503 : 401, { error: user.error_message });
    if (user?.access_denied) return sendJson(res, 403, { error: 'Доступ к IKredo не включён для этого Telegram ID. Узнай свой ID командой /myid и попроси владельца добавить его в TELEGRAM_ALLOWED_USER_IDS.' });
    if (!user) return sendJson(res, 401, { error: 'Открой IKredo из Telegram или локальное демо по адресу с ?demo=1.' });
    try { return await apiHandler(req, res, url, user); }
    catch (error) { console.error('API error:', error); return sendJson(res, error.status || 400, { error: error.message || 'Не удалось выполнить запрос.' }); }
  }
  if (req.method === 'GET') return serveStatic(res, url.pathname);
  return sendJson(res, 405, { error: 'Метод не поддерживается.' });
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE' && activePort < PORT + 10) { console.warn(`Port ${activePort} is busy; trying ${activePort + 1}.`); activePort += 1; server.listen(activePort, '127.0.0.1'); return; }
  console.error('IKredo server could not start:', error.message); process.exitCode = 1;
});

const isDirectRun = process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
if (isDirectRun) {
  server.listen(activePort, '127.0.0.1', () => {
    console.log(`IKredo local app: http://127.0.0.1:${activePort}/?demo=1`);
    console.log(`Storage: ${isSupabase ? 'Supabase' : 'persistent local demo JSON'}. AI: ${AI_CONFIGURED ? 'enabled' : 'local suggestions'}.`);
    if (BOT_TOKEN) { void startBot(); setInterval(runReminderScheduler, 30_000); void runReminderScheduler(); }
  });
  process.on('SIGINT', () => server.close(() => process.exit(0)));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
}
