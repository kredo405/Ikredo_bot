const tg = window.Telegram?.WebApp;
tg?.ready?.(); tg?.expand?.();
const demo = new URLSearchParams(location.search).get('demo') === '1';
const initData = tg?.initData || '';
const $ = id => document.getElementById(id);
const state = { profile: {}, tasks: [], inbox: [], schedule: [], insights: {}, finance: null, checkin: null, suggestions: [], lastSuggestions: [], filter: 'open', view: 'plan', selectedDay: null, expanded: new Set(), editingId: null, postponeId: null, pendingTriageId: null, reviewId: null, pinMode: 'set', privacyUnlocked: false, helpTaskId: null };
let toastTimer;
const PIN_KEY = 'ikredo-local-pin-v1';

if (tg?.themeParams?.bg_color) document.documentElement.style.setProperty('--bg', tg.themeParams.bg_color);
if (tg?.themeParams?.text_color) document.documentElement.style.setProperty('--text', tg.themeParams.text_color);
const safe = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const firstName = tg?.initDataUnsafe?.user?.first_name;
if (firstName) $('greetingTitle').innerHTML = `Привет, ${safe(firstName)}<span class="wave">✳</span>`;
$('todayLabel').textContent = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()).toLocaleUpperCase('ru-RU');

function showToast(message) { const el = $('toast'); el.textContent = message; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2800); }
function zonedParts(date, timeZone = state.profile.timezone || 'Europe/Minsk') { const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(date)); return Object.fromEntries(parts.map(part => [part.type, part.value])); }
function localInputDate(value) { if (!value) return ''; const p = zonedParts(value); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; }
function inputDateToUtc(value) { if (!value) return ''; const [day, clock] = value.split('T'); const [year, month, date] = day.split('-').map(Number); const [hour, minute] = clock.split(':').map(Number); const desired = Date.UTC(year, month - 1, date, hour, minute); let guess = desired; const zone = state.profile.timezone || 'Europe/Minsk'; for (let i = 0; i < 4; i++) { const p = zonedParts(guess, zone); const actual = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second); const drift = desired - actual; if (!drift) break; guess += drift; } return new Date(guess).toISOString(); }
function dateLabel(value) {
  if (!value) return '';
  const date = new Date(value); const targetKey = dateKey(date); const todayKey = dateKey(new Date()); const [year, month, dayOfMonth] = todayKey.split('-').map(Number); const nextDay = new Date(Date.UTC(year, month - 1, dayOfMonth + 1)); const tomorrowKey = `${nextDay.getUTCFullYear()}-${String(nextDay.getUTCMonth() + 1).padStart(2, '0')}-${String(nextDay.getUTCDate()).padStart(2, '0')}`; const timeZone = state.profile.timezone || 'Europe/Minsk';
  const day = targetKey === todayKey ? 'Сегодня' : targetKey === tomorrowKey ? 'Завтра' : new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone }).format(date);
  return `${day}, ${new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone }).format(date)}`;
}
function dateKey(date) { const p = new Intl.DateTimeFormat('en-CA', { timeZone: state.profile.timezone || 'Europe/Minsk', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(date)); const v = Object.fromEntries(p.map(x => [x.type, x.value])); return `${v.year}-${v.month}-${v.day}`; }
function apiPath(path) { return `${path}${demo ? `${path.includes('?') ? '&' : '?'}demo=1` : ''}`; }
async function api(path, options = {}) {
  const headers = { 'content-type': 'application/json', ...(initData ? { 'x-telegram-init-data': initData } : {}), ...(options.headers || {}) };
  const response = await fetch(apiPath(path), { ...options, headers });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Не удалось выполнить запрос.');
  return data;
}
async function reload() {
  $('syncLabel').textContent = 'Синхронизация…'; $('connectionStatus').textContent = 'Обновляю данные…';
  try {
    const [bootstrap, finance] = await Promise.all([api('/api/bootstrap'), api(`/api/finance?period=${encodeURIComponent($('financePeriod').value || 'month')}`)]);
    Object.assign(state, bootstrap, { finance });
    if (!state.selectedDay || !state.schedule.some(day => day.day_key === state.selectedDay)) state.selectedDay = state.schedule[0]?.day_key;
    $('syncLabel').textContent = state.mode === 'supabase' ? 'Supabase' : 'Локально';
    $('connectionStatus').textContent = state.mode === 'supabase' ? 'Данные в Supabase' : 'Локальные данные сохранены на этом компьютере';
    renderAll();
  } catch (error) { $('syncLabel').textContent = 'Нет связи'; $('connectionStatus').textContent = error.message || 'Не удалось подключиться к IKredo.'; showToast(error.message || 'Не удалось подключиться к IKredo.'); }
}
function renderAll() { renderTasks(); renderInsights(); renderInbox(); renderFinance(); renderPrivacy(); fillSettings(); $('navTaskCount').textContent = state.tasks.filter(x => x.status === 'open').length; $('navInboxCount').textContent = state.inbox.length; }

function renderCheckin() {
  const level = Number(state.checkin?.energy || state.profile.energy_level || 3);
  document.querySelectorAll('#energyPicks button').forEach(button => button.classList.toggle('active', Number(button.dataset.energy) === level));
  $('moodInput').value = state.checkin?.mood || state.profile.mood_level || 3;
  $('moodLabel').textContent = ['Тяжело', 'Пониженное', 'Нормально', 'Хорошо', 'Отлично'][$('moodInput').value - 1];
  $('bufferSummary').textContent = state.profile.buffer_minutes ?? 15;
}
function renderPlanner() {
  const days = state.schedule || [];
  $('weekStrip').innerHTML = days.map(day => {
    const date = new Date(`${day.day_key}T12:00:00`); const today = dateKey(new Date()) === day.day_key;
    return `<button class="week-day ${today ? 'today' : ''} ${day.day_key === state.selectedDay ? 'selected' : ''} ${day.overloaded ? 'overloaded' : ''}" data-day="${day.day_key}"><span class="weekday">${new Intl.DateTimeFormat('ru-RU', { weekday: 'short' }).format(date)}</span><span class="daynum">${date.getDate()}</span><span class="load-bar"><i style="width:${Math.min(100, day.load_percent)}%"></i></span></button>`;
  }).join('');
  const selected = days.find(day => day.day_key === state.selectedDay) || days[0];
  const warning = $('loadWarning'); warning.hidden = !selected?.warning; warning.textContent = selected?.warning || '';
  const summaryTasks = selected?.tasks || [];
  if (summaryTasks.length && !state.focusPinned) {
    const candidates = summaryTasks.flatMap(task => {
      const steps = (task.steps || []).filter(step => !step.done && step.scheduled_at && dateKey(step.scheduled_at) === state.selectedDay).map(step => ({ task, step, at: step.scheduled_at }));
      if (steps.length) return steps;
      return task.scheduled_at && dateKey(task.scheduled_at) === state.selectedDay ? [{ task, step: null, at: task.scheduled_at }] : [];
    }).sort((a, b) => new Date(a.at) - new Date(b.at));
    const next = candidates[0];
    if (next) { $('focusCard').hidden = false; $('focusTitle').textContent = next.task.is_private && !state.privacyUnlocked ? '🔒 Закрытая задача' : next.task.title; $('focusTime').textContent = `${dateLabel(next.at)}${next.step ? ` · шаг ${next.step.minutes || 15} мин` : ''}`; $('focusTip').textContent = next.task.is_private && !state.privacyUnlocked ? 'Разблокируй приватную зону, чтобы увидеть подсказку.' : next.step?.title || next.task.ai_tip || 'Начни с первого небольшого шага.'; $('focusDuration').textContent = next.step?.minutes || next.task.estimated_minutes || state.profile.preferred_focus_minutes || 25; $('focusStart').dataset.taskId = next.task.id; $('focusStart').dataset.stepId = next.step?.id || ''; }
    else $('focusCard').hidden = true;
  } else if (!state.focusPinned) $('focusCard').hidden = true;
  const windows = selected?.free_windows || [];
  $('windowList').innerHTML = windows.length ? windows.slice(0, 5).map(window => `<div class="window-row"><span class="window-time">${new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: state.profile.timezone }).format(new Date(window.start))}–${new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: state.profile.timezone }).format(new Date(window.end))}</span><small>${window.minutes} мин свободно</small><button data-window-start="${window.start}">+ Запланировать</button></div>`).join('') : '<div class="archive-hint">Нет свободных окон от 5 минут в рабочем времени.</div>';
}

function visibleTaskTitle(task) { return task.is_private && !state.privacyUnlocked ? '🔒 Закрытая задача' : safe(task.title); }
function taskCard(task) {
  const isDone = task.status === 'done'; const overdue = task.deadline_at && new Date(task.deadline_at) < new Date() && !isDone;
  const privateLocked = task.is_private && !state.privacyUnlocked;
  const blocked = task.blocked;
  const riskText = task.risk_level === 'high' ? 'Риск высокий' : task.risk_level === 'medium' ? 'Риск средний' : '';
  const schedule = task.scheduled_at ? `<span class="meta-chip ${overdue ? 'late' : 'soon'}">◷ ${safe(dateLabel(task.scheduled_at))}</span>` : '<span class="meta-chip">◷ Без времени</span>';
  const deadline = task.deadline_at ? `<span class="meta-chip ${overdue ? 'late' : ''}">⚑ До ${safe(dateLabel(task.deadline_at))}</span>` : '';
  const actualTimer = sessionStorage.getItem(`ikredo-focus-${task.id}`);
  const timer = actualTimer ? `<span class="timer-chip" data-timer="${task.id}">Фокус ${Math.max(1, Math.floor((Date.now() - Number(actualTimer)) / 60000))} мин</span>` : '';
  const steps = (task.steps || []).map(step => `<label class="step-row ${step.done ? 'done' : ''}"><input type="checkbox" data-step-id="${safe(step.id)}" ${step.done ? 'checked' : ''}><span>${safe(step.title)} <small>· ${step.minutes || 15} мин${step.scheduled_at ? ` · ${safe(dateLabel(step.scheduled_at))}` : ''}</small></span></label>`).join('');
  const criteria = (task.success_criteria || []).map(item => `<li>${safe(item)}</li>`).join('');
  const dependencyNames = (task.dependency_ids || []).map(id => state.tasks.find(item => item.id === id)).filter(Boolean).map(dep => dep.is_private && !state.privacyUnlocked ? 'Закрытая задача' : dep.title);
  return `<article class="task-card ${overdue ? 'overdue' : ''} ${task.risk_level === 'high' ? 'risk-high' : ''} ${isDone ? 'completed' : ''}" data-id="${safe(task.id)}">
    <div class="task-head"><button class="check-button" data-action="complete" aria-label="${isDone ? 'Вернуть' : 'Завершить'}">${isDone ? '✓' : ''}</button><div class="task-main"><div class="task-title">${visibleTaskTitle(task)}</div><div class="task-meta">${schedule}${deadline}<span class="meta-chip">◴ ${task.estimated_minutes || 25} мин</span>${task.priority === 'high' ? '<span class="meta-chip">⚑ Приоритет</span>' : ''}${task.project ? `<span class="meta-chip">▱ ${safe(task.project)}</span>` : ''}${task.context ? `<span class="meta-chip">⌖ ${safe(task.context)}</span>` : ''}${riskText ? `<span class="meta-chip risk-chip ${task.risk_level}">${riskText} ${task.risk_score}%</span>` : ''}${blocked ? '<span class="meta-chip risk-chip high">Ждёт зависимости</span>' : ''}${task.recurrence_text ? `<span class="meta-chip">↻ ${safe(task.recurrence_text)}</span>` : ''}${timer}</div></div><button class="task-menu" data-action="toggle-details" aria-label="Подробнее">${state.expanded.has(task.id) ? '⌃' : '···'}</button></div>
    ${!isDone ? `<div class="task-actions"><button class="task-action highlight" data-action="start">▶ Фокус</button>${!privateLocked ? '<button class="task-action" data-action="stuck">Застрял</button>' : ''}<button class="task-action" data-action="postpone">Перенести</button><button class="task-action" data-action="edit">Изменить</button>${task.is_private ? '' : '<button class="task-action" data-action="breakdown">Шаги ИИ</button>'}<button class="task-action danger" data-action="delete">Удалить</button></div>` : ''}
    ${state.expanded.has(task.id) ? `<div class="task-details">${privateLocked ? '<div class="private-cover">🔒 Детали скрыты. Разблокируй локальную приватную зону в настройках.</div>' : `${task.ai_tip ? `<div class="task-tip"><strong>✦ ${task.steps?.length ? 'Первый шаг' : 'Короткая подсказка'}</strong><br>${safe(task.ai_tip)}</div>` : ''}${task.notes ? `<div class="detail-section"><div class="detail-title">Контекст</div><div class="private-cover">${safe(task.notes)}</div></div>` : ''}${steps ? `<div class="detail-section"><div class="detail-title">План по шагам</div>${steps}</div>` : ''}${criteria ? `<div class="detail-section"><div class="detail-title">Готово, когда</div><ul class="criteria">${criteria}</ul></div>` : ''}${dependencyNames.length ? `<div class="detail-section"><div class="detail-title">Сначала нужно</div><div class="private-cover">${dependencyNames.map(safe).join(' · ')}</div></div>` : ''}${task.solution_notes ? `<div class="detail-section"><div class="detail-title">Решение / итог</div><div class="private-cover">${safe(task.solution_notes)}</div></div>` : ''}`}</div>` : ''}
  </article>`;
}
function renderTasks() {
  const all = state.tasks || []; const open = all.filter(task => task.status === 'open'); const done = all.filter(task => task.status === 'done');
  $('openCount').textContent = open.length; $('doneCount').textContent = done.length;
  $('taskCount').textContent = open.length ? `${open.length} активных · ${all.filter(task => task.risk_level === 'high' && task.status === 'open').length} с высоким риском` : 'Все задачи, шаги и решения';
  const sortByPlan = (a, b) => (a.scheduled_at || a.deadline_at || '9999').localeCompare(b.scheduled_at || b.deadline_at || '9999');
  const visible = (state.filter === 'open' ? open : state.filter === 'done' ? done : all.filter(task => task.status !== 'cancelled')).sort(sortByPlan);
  $('taskList').innerHTML = visible.map(taskCard).join(''); $('emptyState').hidden = visible.length > 0;
}
function renderInsights() {
  const stats = state.insights || {};
  $('statsGrid').innerHTML = `<div class="stat"><strong>${stats.completed_count || 0}</strong><span>готово</span></div><div class="stat"><strong>${stats.postponed_count || 0}</strong><span>переносов</span></div><div class="stat"><strong>${stats.estimate_accuracy == null ? '—' : `${stats.estimate_accuracy}%`}</strong><span>факт / оценка</span></div><div class="stat"><strong>${stats.average_energy || '—'}</strong><span>энергия</span></div>`;
  const moved = stats.moved_often?.[0]; const accuracy = stats.estimate_accuracy;
  $('insightNote').textContent = moved ? `Чаще переносится «${moved.title}». Попробуй разделить её на короткие шаги и пересмотреть оценку.` : accuracy ? `Твои оценки в среднем составили ${accuracy}% фактического времени. IKredo использует эту разницу для следующих планов.` : 'Собираю данные, чтобы замечать повторяющиеся сложности и точнее планировать.';
}
function formatMoney(value, currency = state.finance?.currency || 'BYN') { try { return new Intl.NumberFormat('ru-RU', { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(value) || 0); } catch { return `${Number(value || 0).toFixed(2)} ${currency}`; } }
function renderFinance() {
  const data = state.finance || { currency: state.profile.financial_currency || 'BYN', income: 0, expenses: 0, expensesByCategory: {}, transactions: [], budgets: [], goals: [] };
  $('financeCurrency').value = data.currency || 'BYN';
  $('financeSummary').innerHTML = `<article class="finance-total income"><span>Доходы</span><strong>${formatMoney(data.income, data.currency)}</strong></article><article class="finance-total expense"><span>Расходы</span><strong>${formatMoney(data.expenses, data.currency)}</strong></article><article class="finance-total balance"><span>Баланс периода</span><strong>${formatMoney(data.income - data.expenses, data.currency)}</strong></article>`;
  const categories = Object.entries(data.expensesByCategory || {}).sort((a,b) => b[1]-a[1]);
  $('financeCategories').innerHTML = categories.length ? categories.map(([name, amount]) => `<div class="finance-category"><div><span>${safe(name)}</span><strong>${formatMoney(amount, data.currency)}</strong></div><i><b style="width:${Math.max(3, Math.round(amount / Math.max(...categories.map(([, value]) => value)) * 100))}%"></b></i></div>`).join('') : '<p class="finance-empty">Расходы за этот период пока не записаны.</p>';
  const rows = data.selected || [];
  $('financeTransactions').innerHTML = rows.length ? rows.slice(0, 30).map(row => `<article class="finance-transaction"><span class="finance-sign ${row.type}">${row.type === 'income' ? '+' : '−'}</span><div class="finance-tx-copy"><strong>${safe(row.merchant || row.description || row.category || 'Операция')}</strong><small>${safe(row.category || 'Другое')} · ${safe(new Date(row.occurred_at).toLocaleDateString('ru-RU'))}</small></div><b class="${row.type}">${row.type === 'income' ? '+' : '−'}${formatMoney(row.amount, row.currency)}</b></article>`).join('') : '<p class="finance-empty">Добавь первую операцию или напиши боту в Telegram, например: «купил продукты за 28 BYN».</p>';
  const budgets = data.budgets || [];
  $('financeBudgets').innerHTML = budgets.length ? budgets.filter(item => item.active !== false).map(budget => { const spent = (data.transactions || []).filter(row => row.type === 'expense' && row.category === budget.category && row.currency === budget.currency && new Date(row.occurred_at).getMonth() === new Date().getMonth()).reduce((sum,row) => sum + Number(row.amount || 0), 0); const pct = Math.min(100, Math.round(spent / Number(budget.amount) * 100)); return `<div class="finance-list-row"><div><strong>${safe(budget.category)}</strong><small>${formatMoney(spent,budget.currency)} из ${formatMoney(budget.amount,budget.currency)}</small></div><span>${pct}%</span><i><b style="width:${pct}%"></b></i></div>`; }).join('') || '<p class="finance-empty">Лимитов пока нет.</p>' : '<p class="finance-empty">Лимитов пока нет.</p>';
  $('financeGoals').innerHTML = data.goals?.length ? data.goals.filter(goal => goal.status !== 'completed').map(goal => { const pct = Math.min(100, Math.round(Number(goal.current_amount || 0) / Number(goal.target_amount || 1) * 100)); return `<div class="finance-list-row"><div><strong>${safe(goal.name)}</strong><small>${formatMoney(goal.current_amount,goal.currency)} из ${formatMoney(goal.target_amount,goal.currency)}</small></div><span>${pct}%</span><i><b style="width:${pct}%"></b></i></div>`; }).join('') || '<p class="finance-empty">Целей пока нет.</p>' : '<p class="finance-empty">Целей пока нет.</p>';
}
async function saveFinanceTransaction(event) {
  event.preventDefault(); const form = event.currentTarget; const data = Object.fromEntries(new FormData(form));
  data.amount = Number(data.amount); data.currency = $('financeCurrency').value; data.occurred_at = data.occurred_at ? `${data.occurred_at}T12:00:00` : new Date().toISOString();
  try { await api('/api/finance/transactions', { method: 'POST', body: JSON.stringify(data) }); form.reset(); form.elements.namedItem('occurred_at').value = dateKey(new Date()); await reload(); showToast('Операция сохранена'); }
  catch (error) { showToast(error.message); }
}
async function saveFinanceBudget(event) {
  event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget)); data.amount = Number(data.amount); data.currency = $('financeCurrency').value;
  try { await api('/api/finance/budgets', { method: 'POST', body: JSON.stringify(data) }); event.currentTarget.reset(); await reload(); showToast('Месячный лимит сохранён'); }
  catch (error) { showToast(error.message); }
}
async function saveFinanceGoal(event) {
  event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget)); data.target_amount = Number(data.target_amount); data.currency = $('financeCurrency').value;
  try { await api('/api/finance/goals', { method: 'POST', body: JSON.stringify(data) }); event.currentTarget.reset(); await reload(); showToast('Цель накоплений добавлена'); }
  catch (error) { showToast(error.message); }
}
function renderInbox() {
  $('navInboxCount').textContent = state.inbox.length;
  $('inboxEmpty').hidden = state.inbox.length > 0;
  $('inboxList').innerHTML = state.inbox.map(item => `<article class="inbox-item" data-inbox-id="${safe(item.id)}"><div class="inbox-raw">${safe(item.raw_text)}</div><div class="inbox-meta">${item.status === 'triaged' ? 'Разобрано · можно добавить в план' : 'Нужно разобрать'} · ${safe(new Date(item.created_at).toLocaleString('ru-RU'))}</div><div class="inbox-actions">${item.status === 'triaged' ? '<button class="triage" data-inbox-action="triage">Посмотреть предложение</button>' : '<button class="triage" data-inbox-action="triage">Разобрать с ИИ</button>'}<button data-inbox-action="delete">Удалить</button></div></article>`).join('');
}
function renderPrivacy() {
  const configured = Boolean(localStorage.getItem(PIN_KEY));
  $('privacyStatus').textContent = configured ? state.privacyUnlocked ? 'PIN настроен. Приватная зона разблокирована до закрытия страницы.' : 'PIN настроен. Содержание закрытых задач скрыто.' : 'PIN ещё не настроен. Закрытые задачи будут скрыты, пока PIN не установлен.';
  $('pinSetupButton').textContent = configured ? state.privacyUnlocked ? 'Заблокировать приватную зону' : 'Разблокировать приватную зону' : 'Настроить PIN';
}
function fillSettings() {
  const profile = state.profile || {}; const form = $('settingsForm');
  for (const [key, value] of Object.entries(profile)) {
    const field = form.elements.namedItem(key); if (!field) continue;
    if (field.type === 'checkbox') field.checked = Boolean(value); else field.value = value ?? '';
  }
}

function setView(view) {
  state.view = view;
  document.querySelectorAll('.tab').forEach(tab => tab.classList.toggle('active', tab.dataset.view === view));
  document.querySelectorAll('.view').forEach(section => section.classList.toggle('active', section.id === `view-${view}`));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function fillDependencyOptions(selected = []) {
  $('dependencyInput').innerHTML = state.tasks.filter(task => task.status === 'open' && task.id !== state.editingId).map(task => `<option value="${safe(task.id)}" ${selected.includes(task.id) ? 'selected' : ''}>${safe(task.is_private && !state.privacyUnlocked ? '🔒 Закрытая задача' : task.title)}</option>`).join('');
}
function openTaskDialog(task = null, scheduled = '') {
  state.editingId = task?.id || null;
  const form = $('taskForm'); form.reset();
  $('taskDialogTitle').textContent = task ? 'Изменить задачу' : 'Новая задача';
  $('titleInput').value = task?.title || '';
  $('notesInput').value = task?.notes || '';
  $('scheduledInput').value = task?.scheduled_at ? localInputDate(task.scheduled_at) : scheduled ? localInputDate(scheduled) : '';
  $('deadlineInput').value = localInputDate(task?.deadline_at);
  $('durationInput').value = task?.estimated_minutes || state.profile.preferred_focus_minutes || 25;
  $('priorityInput').value = task?.priority || 'normal';
  $('taskEnergyInput').value = task?.energy_required || state.checkin?.energy || state.profile.energy_level || 3;
  $('projectInput').value = task?.project || '';
  $('contextInput').value = task?.context || '';
  $('recurrenceInput').value = task?.recurrence_text || '';
  $('privateInput').checked = Boolean(task?.is_private);
  fillDependencyOptions(task?.dependency_ids || []);
  $('aiPreview').innerHTML = task ? '<span class="ai-icon">✦</span><span>После сохранения пересчитаю риски и обновлю план.</span>' : '<span class="ai-icon">✦</span><span>Проверю, нужно ли разбить дело на этапы. Простые поручения останутся одним пунктом.</span>';
  $('taskDialog').showModal(); setTimeout(() => $('titleInput').focus(), 40);
}
function taskPayload(form) {
  const data = new FormData(form); const scheduled = data.get('scheduled_at'); const deadline = data.get('deadline_at');
  return { title: data.get('title'), notes: data.get('notes'), scheduled_at: scheduled ? inputDateToUtc(scheduled) : '', deadline_at: deadline ? inputDateToUtc(deadline) : '', estimated_minutes: Number(data.get('estimated_minutes')) || state.profile.preferred_focus_minutes || 25, priority: data.get('priority'), energy_required: Number(data.get('energy_required')) || 3, project: data.get('project'), context: data.get('context'), recurrence_text: data.get('recurrence_text'), dependency_ids: [...$('dependencyInput').selectedOptions].map(option => option.value), is_private: $('privateInput').checked };
}
async function submitTask(event) {
  event.preventDefault(); const button = $('saveButton'); button.disabled = true; button.textContent = state.editingId ? 'Сохраняю…' : 'Добавляю…';
  try {
    const payload = taskPayload(event.currentTarget);
    if (payload.is_private && !localStorage.getItem(PIN_KEY)) { showToast('Сначала настрой PIN в разделе «Настройки».'); button.disabled = false; button.innerHTML = 'Сохранить задачу <span>→</span>'; return; }
    const saved = state.editingId
      ? await api(`/api/tasks/${encodeURIComponent(state.editingId)}`, { method: 'PATCH', body: JSON.stringify(payload) })
      : await api('/api/tasks', { method: 'POST', body: JSON.stringify(payload) });
    $('taskDialog').close(); state.expanded.clear(); await reload();
    showToast(state.editingId ? 'Изменения сохранены' : saved.task?.steps?.length ? 'Задача добавлена и разбита на шаги' : 'Задача добавлена одним пунктом');
  } catch (error) { showToast(error.message); }
  finally { button.disabled = false; button.innerHTML = 'Сохранить задачу <span>→</span>'; }
}
async function toggleComplete(task) {
  if (task.status === 'done') {
    try { await api(`/api/tasks/${task.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'open' }) }); await reload(); }
    catch (error) { showToast(error.message); }
    return;
  }
  const timerStart = Number(sessionStorage.getItem(`ikredo-focus-${task.id}`));
  const defaultMinutes = timerStart ? Math.max(1, Math.round((Date.now() - timerStart) / 60000)) : task.estimated_minutes || '';
  const actual = prompt('Сколько минут заняло дело? Оставь поле пустым, если не помнишь.', defaultMinutes);
  if (actual === null) return;
  const note = prompt('Хочешь сохранить итог или решение для будущего поиска? (необязательно)', '') || '';
  try {
    const result = await api(`/api/tasks/${task.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'done', actual_minutes: Number(actual) || null, solution_notes: note }) });
    sessionStorage.removeItem(`ikredo-focus-${task.id}`); if (state.focusTaskId === task.id) { state.focusPinned = false; state.focusTaskId = null; } await reload();
    showToast(result.next_task ? 'Готово · следующая повторяющаяся задача создана' : 'Отлично, задача завершена');
    if (tg?.HapticFeedback) tg.HapticFeedback.notificationOccurred('success');
  } catch (error) { showToast(error.message); }
}
async function taskAction(event) {
  const actionButton = event.target.closest('[data-action]'); if (!actionButton) return;
  const card = actionButton.closest('[data-id]'); const task = state.tasks.find(item => item.id === card?.dataset.id); if (!task) return;
  const action = actionButton.dataset.action;
  if (action === 'toggle-details') { state.expanded.has(task.id) ? state.expanded.delete(task.id) : state.expanded.add(task.id); renderTasks(); return; }
  if (action === 'complete') return toggleComplete(task);
  if (action === 'start') return startFocus(task);
  if (action === 'stuck') {
    state.helpTaskId = task.id; $('helpContent').textContent = 'Ищу самый лёгкий следующий шаг…'; $('helpDialog').showModal();
    try { const data = await api(`/api/tasks/${task.id}/stuck`, { method: 'POST', body: '{}' }); $('helpContent').textContent = data.help; }
    catch (error) { $('helpContent').textContent = error.message; } return;
  }
  if (action === 'breakdown') {
    actionButton.disabled = true;
    try { await api(`/api/tasks/${task.id}/breakdown`, { method: 'POST', body: '{}' }); state.expanded.add(task.id); await reload(); showToast('Шаги и критерии обновлены'); }
    catch (error) { showToast(error.message); } return;
  }
  if (action === 'postpone') {
    state.postponeId = task.id; const suggested = task.scheduled_at ? new Date(new Date(task.scheduled_at).getTime() + 86_400_000) : new Date(Date.now() + 86_400_000);
    $('postponeTime').value = localInputDate(suggested); $('postponeNote').value = ''; $('postponeDialog').showModal(); return;
  }
  if (action === 'edit') {
    if (task.is_private && !state.privacyUnlocked) { setView('settings'); showToast('Разблокируй приватную зону, чтобы изменить закрытое дело.'); return; }
    openTaskDialog(task); return;
  }
  if (action === 'delete') {
    if (!confirm(`Удалить «${task.is_private && !state.privacyUnlocked ? 'закрытую задачу' : task.title}»?`)) return;
    try { await api(`/api/tasks/${task.id}`, { method: 'DELETE' }); await reload(); showToast('Задача удалена'); }
    catch (error) { showToast(error.message); }
  }
}

async function startFocus(task, step = null) {
  try {
    await api(`/api/tasks/${task.id}`, { method: 'PATCH', body: JSON.stringify({ started_at: true }) });
    sessionStorage.setItem(`ikredo-focus-${task.id}`, String(Date.now())); state.focusPinned = true;
    $('focusCard').hidden = false; $('focusTitle').textContent = task.is_private && !state.privacyUnlocked ? '🔒 Закрытая задача' : task.title;
    state.focusTaskId = task.id;
    $('focusTime').textContent = step ? `Шаг · ${step.minutes || 15} мин` : 'Фокус начат'; $('focusTip').textContent = task.is_private && !state.privacyUnlocked ? 'Разблокируй приватную зону для подробностей.' : step?.title || task.ai_tip || 'Начни с первого небольшого шага.';
    $('focusDuration').textContent = step?.minutes || task.estimated_minutes || state.profile.preferred_focus_minutes || 25; $('focusStart').dataset.taskId = task.id;
    renderTasks(); showToast('Фокус начат · я засеку время');
  } catch (error) { showToast(error.message); }
}

async function submitPostpone(event) {
  event.preventDefault(); const scheduled = $('postponeTime').value;
  const reason = $('postponeReason').value + ($('postponeNote').value.trim() ? ` — ${$('postponeNote').value.trim()}` : '');
  try { await api(`/api/tasks/${state.postponeId}/postpone`, { method: 'POST', body: JSON.stringify({ scheduled_at: inputDateToUtc(scheduled), reason }) }); $('postponeDialog').close(); await reload(); showToast('Перенёс и записал причину'); }
  catch (error) { showToast(error.message); }
}

async function requestSuggestions(minutes) {
  const energy = Number(state.checkin?.energy || state.profile.energy_level || 3);
  try {
    const data = await api('/api/planner/suggest', { method: 'POST', body: JSON.stringify({ minutes, energy }) });
    state.lastSuggestions = data.tasks || [];
    const box = $('suggestionBox'); box.hidden = false;
    box.innerHTML = data.tasks.length ? `<div class="suggestion-title">Лучше всего подойдёт на ${minutes} минут</div>${data.tasks.slice(0, 3).map(task => `<div class="suggestion-item"><span>${safe(task.is_private && !state.privacyUnlocked ? '🔒 Закрытая задача' : task.title)}${task.suggested_step && !task.is_private ? `<br><small>Шаг: ${safe(task.suggested_step.title)} · ${task.suggested_minutes} мин</small>` : ` · ${task.suggested_minutes || task.estimated_minutes || 25} мин`}</span><button data-suggestion-task="${safe(task.id)}">Начать →</button></div>`).join('')}` : '<div class="suggestion-title">Пока нет подходящих коротких задач. Добавь дело или разбей большое на шаги.</div>';
  } catch (error) { showToast(error.message); }
}
async function runAutoPlan() {
  const button = $('autoPlanButton'); button.disabled = true;
  try {
    const result = await api('/api/planner/plan', { method: 'POST', body: '{}' }); await reload();
    const skipped = result.unscheduled_count ? ` ${result.unscheduled_count} задач не поместились в неделю.` : '';
    showToast(`Расставил по свободным окнам ${result.placements.length} задач.${skipped}`);
  } catch (error) { showToast(error.message); }
  finally { button.disabled = false; }
}

async function saveInbox(event) {
  event.preventDefault(); const input = $('inboxInput'); const raw_text = input.value.trim(); if (!raw_text) return;
  try { await api('/api/inbox', { method: 'POST', body: JSON.stringify({ raw_text }) }); input.value = ''; await reload(); showToast('Мысль сохранена во входящих'); }
  catch (error) { showToast(error.message); }
}
async function inboxAction(event) {
  const button = event.target.closest('[data-inbox-action]'); if (!button) return;
  const id = button.closest('[data-inbox-id]').dataset.inboxId;
  if (button.dataset.inboxAction === 'delete') {
    try { await api(`/api/inbox/${id}`, { method: 'DELETE' }); await reload(); }
    catch (error) { showToast(error.message); }
  }
  if (button.dataset.inboxAction === 'triage') {
    state.pendingTriageId = id; const existing = state.inbox.find(item => item.id === id)?.triage;
    $('triagePreview').textContent = 'Анализирую заметку…'; $('triageDialog').showModal();
    try {
      const data = existing?.title ? { triage: existing } : await api(`/api/inbox/${id}/triage`, { method: 'POST', body: '{}' });
      const t = data.triage; $('triagePreview').innerHTML = `<strong>${safe(t.title)}</strong><br>${safe(t.notes || '')}<br><br>Проект: ${safe(t.project || 'не выбран')}<br>Приоритет: ${safe(t.priority)} · ${t.estimated_minutes} мин · энергия ${t.energy_required}/5${t.context ? `<br>Контекст: ${safe(t.context)}` : ''}${t.needs_clarification ? '<br><br>В заметке не хватает деталей — можно уточнить после добавления.' : ''}`;
      await reload();
    } catch (error) { $('triagePreview').textContent = error.message; }
  }
}
async function convertInbox(event) {
  event.preventDefault(); if (!state.pendingTriageId) return;
  try { await api(`/api/inbox/${state.pendingTriageId}/convert`, { method: 'POST', body: '{}' }); $('triageDialog').close(); state.pendingTriageId = null; await reload(); showToast('Превратил заметку в задачу с планом шагов'); }
  catch (error) { showToast(error.message); }
}

let searchTimer;
async function searchArchive(query) {
  if (!query.trim()) { $('archiveResults').innerHTML = '<div class="archive-hint">Завершённые задачи и заметки появятся здесь. Введи запрос обычными словами.</div>'; return; }
  $('archiveResults').innerHTML = '<div class="archive-hint">Ищу по архиву и решениям…</div>';
  try {
    const data = await api(`/api/search?q=${encodeURIComponent(query)}`);
    $('archiveResults').innerHTML = data.results.length ? data.results.map(task => `<article class="archive-result"><h3>${safe(task.is_private && !state.privacyUnlocked ? '🔒 Закрытая задача' : task.title)}</h3><p>${task.is_private && !state.privacyUnlocked ? 'Приватная запись скрыта.' : safe(task.solution_notes || task.notes || task.ai_tip || '')}</p><small>${task.status === 'done' ? 'Завершено' : 'Активно'}${task.project ? ` · ${safe(task.project)}` : ''}${task.completed_at ? ` · ${safe(dateLabel(task.completed_at))}` : ''}</small></article>`).join('') : '<div class="archive-hint">Совпадений пока нет. Попробуй другие слова или добавь заметку к завершённому делу.</div>';
  } catch (error) { $('archiveResults').innerHTML = `<div class="archive-hint">${safe(error.message)}</div>`; }
}

async function saveSettings(event) {
  event.preventDefault(); const form = new FormData(event.currentTarget); const data = Object.fromEntries(form.entries());
  data.reminders_enabled = form.get('reminders_enabled') === 'on';
  for (const key of ['daily_capacity_minutes', 'buffer_minutes', 'preferred_focus_minutes']) data[key] = Number(data[key]);
  try { const saved = await api('/api/settings', { method: 'PUT', body: JSON.stringify(data) }); state.profile = saved.profile; await reload(); showToast('Настройки сохранены'); }
  catch (error) { showToast(error.message); }
}
async function saveEnergy() {
  const energy = Number(document.querySelector('#energyPicks button.active')?.dataset.energy || state.profile.energy_level || 3);
  const mood = Number($('moodInput').value);
  try { const result = await api('/api/checkin', { method: 'POST', body: JSON.stringify({ energy, mood }) }); state.checkin = result; state.profile.energy_level = energy; state.profile.mood_level = mood; renderCheckin(); }
  catch (error) { showToast(error.message); }
}

async function showReview(kind) {
  $('reviewTitle').textContent = kind === 'evening' ? 'Вечерний обзор' : 'Старт дня';
  $('reviewContent').textContent = 'Собираю краткий обзор…'; $('reviewResponse').value = ''; $('reviewDialog').showModal();
  try { const data = await api('/api/review', { method: 'POST', body: JSON.stringify({ kind }) }); state.reviewId = data.review.id; $('reviewContent').textContent = data.review.content; $('reviewResponse').value = data.review.response || ''; }
  catch (error) { $('reviewContent').textContent = error.message; }
}
async function saveReview(event) {
  event.preventDefault(); if (!state.reviewId) { $('reviewDialog').close(); return; }
  try { const result = await api('/api/review/respond', { method: 'POST', body: JSON.stringify({ review_id: state.reviewId, response: $('reviewResponse').value }) }); $('reviewDialog').close(); await reload(); showToast(result.adapted ? `Вывод сохранён · на завтра перенесено ${result.adapted.carried_count} дел` : 'Записал вывод для завтрашнего плана'); }
  catch (error) { showToast(error.message); }
}

async function derivePin(pin, salt) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 140000, hash: 'SHA-256' }, material, 256);
  return [...new Uint8Array(bits)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
function getPinData() { try { return JSON.parse(localStorage.getItem(PIN_KEY) || 'null'); } catch { return null; } }
function beginPinFlow() {
  if (state.privacyUnlocked && getPinData()) { state.privacyUnlocked = false; renderPrivacy(); renderTasks(); showToast('Приватная зона заблокирована'); return; }
  state.pinMode = getPinData() ? 'unlock' : 'set'; $('pinTitle').textContent = state.pinMode === 'set' ? 'Создать локальный PIN' : 'Разблокировать';
  $('pinConfirmLabel').hidden = state.pinMode !== 'set'; $('pinConfirmInput').hidden = state.pinMode !== 'set'; $('pinForm').reset(); $('pinDialog').showModal();
}
async function submitPin(event) {
  event.preventDefault(); const pin = $('pinInput').value;
  if (!/^\d{4,12}$/.test(pin)) return showToast('PIN должен состоять из 4–12 цифр.');
  if (state.pinMode === 'set') {
    if (pin !== $('pinConfirmInput').value) return showToast('PIN-коды не совпали.');
    const salt = crypto.getRandomValues(new Uint8Array(16)); const hash = await derivePin(pin, salt);
    localStorage.setItem(PIN_KEY, JSON.stringify({ salt: [...salt], hash })); state.privacyUnlocked = true;
  } else {
    const saved = getPinData(); const hash = await derivePin(pin, new Uint8Array(saved.salt));
    if (hash !== saved.hash) return showToast('Неверный PIN.'); state.privacyUnlocked = true;
  }
  $('pinDialog').close(); renderPrivacy(); renderTasks(); showToast('Приватная зона разблокирована на этой странице');
}

async function downloadBackup() {
  try {
    const data = await api('/api/export'); const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `ikredo-backup-${new Date().toISOString().slice(0, 10)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 2000); showToast('Резервная копия скачана');
  } catch (error) { showToast(error.message); }
}
async function deleteAccount() {
  if (prompt('Это удалит задачи, настройки, заметки и историю. Для подтверждения введи УДАЛИТЬ:') !== 'УДАЛИТЬ') return;
  try { await api('/api/account', { method: 'DELETE', body: JSON.stringify({ confirm: 'УДАЛИТЬ' }) }); localStorage.removeItem(PIN_KEY); state.tasks = []; state.inbox = []; state.profile = {}; state.schedule = []; state.checkin = null; state.insights = {}; renderAll(); showToast('Данные аккаунта удалены'); }
  catch (error) { showToast(error.message); }
}

document.querySelectorAll('.tab').forEach(tab => tab.addEventListener('click', () => setView(tab.dataset.view)));
$('refreshButton').addEventListener('click', reload);
$('addButton').addEventListener('click', () => openTaskDialog()); $('emptyAddButton').addEventListener('click', () => openTaskDialog());
$('taskForm').addEventListener('submit', submitTask); $('taskList').addEventListener('click', taskAction);
$('taskList').addEventListener('change', async event => {
  const check = event.target.closest('[data-step-id]'); if (!check) return;
  const card = check.closest('[data-id]'); const task = state.tasks.find(item => item.id === card.dataset.id);
  try { await api(`/api/tasks/${task.id}/steps/${encodeURIComponent(check.dataset.stepId)}`, { method: 'PATCH', body: JSON.stringify({ done: check.checked }) }); await reload(); }
  catch (error) { showToast(error.message); }
});
$('suggestionBox').addEventListener('click', async event => {
  const suggestion = event.target.closest('[data-suggestion-task]'); if (!suggestion) return;
  const task = state.tasks.find(item => item.id === suggestion.dataset.suggestionTask); if (!task) return;
  const step = state.lastSuggestions.find(item => item.id === task.id)?.suggested_step;
  await startFocus(task, step || null);
});
document.querySelectorAll('.filter').forEach(button => button.addEventListener('click', () => { state.filter = button.dataset.filter; document.querySelectorAll('.filter').forEach(el => el.classList.toggle('active', el === button)); renderTasks(); }));
$('focusStart').addEventListener('click', async () => { const task = state.tasks.find(item => item.id === $('focusStart').dataset.taskId); const step = task?.steps?.find(item => item.id === $('focusStart').dataset.stepId); if (task) await startFocus(task, step || null); });
$('inboxForm').addEventListener('submit', saveInbox); $('inboxList').addEventListener('click', inboxAction); $('triageForm').addEventListener('submit', convertInbox);
$('searchForm').addEventListener('submit', event => { event.preventDefault(); clearTimeout(searchTimer); searchArchive($('searchInput').value); });
$('searchInput').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => searchArchive($('searchInput').value), 400); });
$('settingsForm').addEventListener('submit', saveSettings);
$('reviewMorning').addEventListener('click', () => showReview('morning')); $('reviewEvening').addEventListener('click', () => showReview('evening')); $('reviewForm').addEventListener('submit', saveReview);
$('financeTransactionForm').addEventListener('submit', saveFinanceTransaction); $('financeBudgetForm').addEventListener('submit', saveFinanceBudget); $('financeGoalForm').addEventListener('submit', saveFinanceGoal);
$('financePeriod').addEventListener('change', reload);
$('financeCurrency').addEventListener('change', async () => { try { const saved = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ financial_currency: $('financeCurrency').value }) }); state.profile = saved.profile; await reload(); } catch (error) { showToast(error.message); } });
$('financeTransactionForm').elements.namedItem('occurred_at').value = dateKey(new Date());
$('pinSetupButton').addEventListener('click', beginPinFlow); $('pinForm').addEventListener('submit', submitPin);
$('exportButton').addEventListener('click', downloadBackup); $('deleteAccountButton').addEventListener('click', deleteAccount);
$('postponeForm').addEventListener('submit', submitPostpone);
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => $(button.dataset.close).close()));

let minuteTicker;
function updateFocusTimer() {
  document.querySelectorAll('[data-timer]').forEach(el => { const started = Number(sessionStorage.getItem(`ikredo-focus-${el.dataset.timer}`)); if (started) el.textContent = `Фокус ${Math.max(1, Math.floor((Date.now() - started) / 60000))} мин`; });
}
reload(); minuteTicker = setInterval(updateFocusTimer, 30_000);
