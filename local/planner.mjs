export function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

export function localDateKey(date = new Date(), timeZone = 'Europe/Minsk') {
  const p = zonedParts(date, timeZone); return `${p.year}-${p.month}-${p.day}`;
}

export function localDateTimeToUtc(dayKey, hhmm, timeZone = 'Europe/Minsk') {
  const [year, month, day] = dayKey.split('-').map(Number);
  const [hour, minute] = hhmm.split(':').map(Number);
  const desired = Date.UTC(year, month - 1, day, hour, minute);
  let guess = desired;
  for (let i = 0; i < 4; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const actual = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    const drift = desired - actual;
    if (!drift) break;
    guess += drift;
  }
  return new Date(guess);
}

export function addLocalDays(dayKey, count) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + count));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function clockValue(time) { const [h, m] = String(time || '09:00').split(':').map(Number); return h * 60 + m; }
function onDay(date, dayKey, timezone) { return localDateKey(new Date(date), timezone) === dayKey; }

export function dailyPlan(tasks, profile, dayKey) {
  const timezone = profile.timezone || 'Europe/Minsk';
  const workdayStart = localDateTimeToUtc(dayKey, profile.workday_start || '09:00', timezone).getTime();
  const end = localDateTimeToUtc(dayKey, profile.workday_end || '17:00', timezone).getTime();
  const start = dayKey === localDateKey(new Date(), timezone) ? Math.max(workdayStart, Date.now()) : workdayStart;
  const durationWindow = Math.max(0, (end - workdayStart) / 60_000);
  const relevant = tasks.filter(task => task.status === 'open' && (
    (task.steps || []).some(step => !step.done && step.scheduled_at && onDay(step.scheduled_at, dayKey, timezone)) ||
    (!(task.steps || []).some(step => step.scheduled_at) && task.scheduled_at && onDay(task.scheduled_at, dayKey, timezone))
  ));
  const blocks = relevant.flatMap(task => {
    const plannedSteps = (task.steps || []).filter(step => !step.done && step.scheduled_at && onDay(step.scheduled_at, dayKey, timezone));
    if (plannedSteps.length) return plannedSteps.map((step, index) => ({ id: `${task.id}:step:${index}`, title: step.title, start: new Date(step.scheduled_at).getTime(), end: new Date(step.scheduled_at).getTime() + (Number(step.minutes) || 15) * 60_000, task }));
    if (task.steps?.some(step => step.scheduled_at)) return [];
    return [{ id: task.id, title: task.title, start: new Date(task.scheduled_at).getTime(), end: new Date(task.scheduled_at).getTime() + (Number(task.estimated_minutes) || 25) * 60_000, task }];
  });
  const ordered = [...blocks].sort((a, b) => a.start - b.start);
  const conflicts = [];
  let latestEnd = ordered[0]?.end || 0;
  for (let i = 1; i < ordered.length; i++) { if (ordered[i].start < latestEnd) conflicts.push(ordered[i].id); latestEnd = Math.max(latestEnd, ordered[i].end); }
  const busy = blocks.reduce((sum, block) => sum + (block.end - block.start) / 60_000, 0);
  const buffers = Math.max(0, blocks.length - 1) * (Number(profile.buffer_minutes) || 0);
  const planned = busy + buffers;
  const maxCapacity = Math.min(Number(profile.daily_capacity_minutes) || 360, durationWindow);
  const free = [];
  let cursor = start;
  for (const block of ordered) {
    const blockStart = Math.max(start, block.start);
    const freeEnd = Math.min(end, blockStart - (cursor === start ? 0 : (Number(profile.buffer_minutes) || 0) * 60_000));
    if (freeEnd - cursor >= 5 * 60_000) free.push({ start: new Date(cursor).toISOString(), end: new Date(freeEnd).toISOString(), minutes: Math.floor((freeEnd - cursor) / 60_000) });
    cursor = Math.max(cursor, block.end + (Number(profile.buffer_minutes) || 0) * 60_000);
  }
  if (end - cursor >= 5 * 60_000) free.push({ start: new Date(cursor).toISOString(), end: new Date(end).toISOString(), minutes: Math.floor((end - cursor) / 60_000) });
  const load = maxCapacity ? Math.round(planned / maxCapacity * 100) : 0;
  return { day_key: dayKey, tasks: relevant, free_windows: free, planned_minutes: Math.round(planned), capacity_minutes: maxCapacity, load_percent: load, overloaded: planned > maxCapacity || conflicts.length > 0, conflicts, warning: conflicts.length ? 'Есть пересекающиеся задачи — сдвинь или сократи одну из них.' : planned > maxCapacity ? 'План перегружен с учётом времени на переключение. Перенеси или сократи часть дел.' : load > 80 ? 'День почти заполнен. Оставь буфер на непредвиденные дела.' : '' };
}

function unresolvedDependency(task, tasks) {
  return (task.dependency_ids || []).some(id => tasks.some(dep => dep.id === id && dep.status !== 'done'));
}

export function riskForTask(task, tasks, profile, now = new Date()) {
  let score = 0;
  const due = task.deadline_at ? new Date(task.deadline_at) : null;
  if (due) {
    const remaining = (due - now) / 60_000;
    const work = Number(task.estimated_minutes) || 30;
    if (remaining < 0) score += 60;
    else if (remaining < work) score += 45;
    else if (remaining < work * 2) score += 25;
    else if (remaining < work * 4) score += 10;
  } else score += 8;
  if (!task.scheduled_at && due) score += 18;
  if ((task.postponed_count || 0) >= 3) score += 25;
  else score += Math.min(18, (task.postponed_count || 0) * 6);
  if (unresolvedDependency(task, tasks)) score += 20;
  if (task.priority === 'high') score += 8;
  if (task.estimated_minutes > (profile.daily_capacity_minutes || 360) * .5) score += 8;
  score = Math.min(100, score);
  return { risk_score: score, risk_level: score >= 65 ? 'high' : score >= 35 ? 'medium' : 'low', blocked: unresolvedDependency(task, tasks) };
}

export function parseRecurrence(text, scheduledAt, timezone) {
  if (!text?.trim()) return null;
  const input = text.trim().toLowerCase();
  const days = { 'понедельник': 1, 'вторник': 2, 'среду': 3, 'среда': 3, 'четверг': 4, 'пятницу': 5, 'пятница': 5, 'субботу': 6, 'суббота': 6, 'воскресенье': 0 };
  const timeMatch = input.match(/(\d{1,2})[:.](\d{2})/);
  const local = scheduledAt ? zonedParts(new Date(scheduledAt), timezone) : {};
  const time = timeMatch ? `${String(timeMatch[1]).padStart(2, '0')}:${timeMatch[2]}` : input.includes('вечер') ? '19:00' : input.includes('утр') ? '09:00' : `${local.hour || '09'}:${local.minute || '00'}`;
  if (/будн|рабоч/.test(input)) return { frequency: 'weekly', weekdays: [1, 2, 3, 4, 5], time };
  for (const [word, day] of Object.entries(days)) if (input.includes(word)) return { frequency: 'weekly', weekdays: [day], time };
  const interval = input.match(/кажд(?:ый|ые|ую)?\s+(\d+)\s+(дн|недел|месяц)/);
  if (interval) return { frequency: interval[2].startsWith('недел') ? 'weekly' : interval[2].startsWith('месяц') ? 'monthly' : 'daily', interval: Math.max(1, Math.min(365, +interval[1])), time };
  if (/кажд.*месяц/.test(input)) return { frequency: 'monthly', interval: 1, time };
  if (/кажд.*недел/.test(input)) return { frequency: 'weekly', interval: 1, time };
  if (/кажд.*день|ежеднев|daily/.test(input)) return { frequency: 'daily', interval: 1, time };
  return { frequency: 'daily', interval: 1, time, note: text };
}

export function nextOccurrence(task, timezone) {
  const rule = task.recurrence;
  if (!rule) return null;
  const base = task.scheduled_at ? new Date(task.scheduled_at) : new Date();
  const local = zonedParts(base, timezone);
  let dayKey = `${local.year}-${local.month}-${local.day}`;
  if (rule.frequency === 'daily') dayKey = addLocalDays(dayKey, Number(rule.interval) || 1);
  else if (rule.frequency === 'weekly') {
    const allowed = rule.weekdays || [];
    let tries = 0;
    do { dayKey = addLocalDays(dayKey, 1); tries++; const weekday = new Date(`${dayKey}T12:00:00Z`).getUTCDay(); if (allowed.length ? allowed.includes(weekday) : tries >= 7 * (Number(rule.interval) || 1)) break; } while (tries < 15);
  } else if (rule.frequency === 'monthly') {
    const [y, m, d] = dayKey.split('-').map(Number); const date = new Date(Date.UTC(y, m - 1 + (Number(rule.interval) || 1), d)); dayKey = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate())).padStart(2, '0')}`;
  }
  return localDateTimeToUtc(dayKey, rule.time || '09:00', timezone).toISOString();
}

export function scheduleUnplanned(tasks, profile, startKey = localDateKey(new Date(), profile.timezone), dayCount = 7) {
  const mutable = tasks.map(task => ({ ...task }));
  const unscheduled = mutable.filter(task => task.status === 'open' && !task.parent_id && !task.scheduled_at && (!task.steps?.length || task.steps.some(step => !step.done)) && !unresolvedDependency(task, mutable))
    .sort((a, b) => ({ high: 0, normal: 1, low: 2 }[a.priority] - { high: 0, normal: 1, low: 2 }[b.priority]) || (a.deadline_at || '9999').localeCompare(b.deadline_at || '9999'));
  const placements = [];
  const days = Array.from({ length: dayCount }, (_, index) => addLocalDays(startKey, index));
  for (const task of unscheduled) {
    const duration = Number(task.estimated_minutes) || 25;
    const pendingSteps = (task.steps || []).filter(step => !step.done);
    const blocks = pendingSteps.length ? pendingSteps.map(step => Math.max(5, Number(step.minutes) || 15)) : [duration];
    let remaining = [...blocks]; const stepTimes = [];
    for (const dayKey of days) {
      const plan = dailyPlan(mutable, profile, dayKey);
      const windows = [...plan.free_windows];
      const bestHours = (profile.productive_hours || []).slice(0, 3).map(item => Number(item.hour));
      if (Number(task.energy_required || 3) >= 4 && bestHours.length) windows.sort((a, b) => {
        const hourA = Number(zonedParts(new Date(a.start), profile.timezone || 'Europe/Minsk').hour);
        const hourB = Number(zonedParts(new Date(b.start), profile.timezone || 'Europe/Minsk').hour);
        return Math.min(...bestHours.map(hour => Math.abs(hourA - hour))) - Math.min(...bestHours.map(hour => Math.abs(hourB - hour)));
      });
      for (const window of windows) {
        const start = new Date(window.start); const end = new Date(window.end);
        while (remaining.length && end - start >= remaining[0] * 60_000) {
          const minutes = remaining.shift();
          const scheduled = new Date(start);
          if (task.deadline_at && scheduled > new Date(task.deadline_at)) { remaining.unshift(minutes); break; }
          stepTimes.push({ start: scheduled.toISOString(), minutes });
          const updated = { ...task, id: `${task.id}:slot:${placements.length}:${stepTimes.length}`, title: task.title, status: 'open', scheduled_at: scheduled.toISOString(), estimated_minutes: minutes };
          mutable.push(updated);
          start.setMinutes(start.getMinutes() + minutes + (Number(profile.buffer_minutes) || 15));
        }
      }
      if (!remaining.length) break;
    }
    if (stepTimes.length) {
      let stepIndex = 0;
      const scheduledSteps = task.steps?.length ? task.steps.map(step => step.done ? step : { ...step, scheduled_at: stepTimes[stepIndex++]?.start || null }) : task.steps;
      placements.push({ id: task.id, scheduled_at: stepTimes[0].start, schedule_blocks: stepTimes, steps: scheduledSteps, complete: remaining.length === 0 });
    }
  }
  return { placements, unscheduled_count: unscheduled.length - placements.filter(item => item.complete).length, days: days.map(dayKey => dailyPlan(tasks, profile, dayKey)) };
}

export function chooseTask(tasks, profile, minutes, energy) {
  return tasks.filter(task => task.status === 'open' && !task.parent_id && !(task.dependency_ids || []).some(id => tasks.some(other => other.id === id && other.status !== 'done')))
    .map(task => {
      const duration = Number(task.estimated_minutes) || Number(profile.preferred_focus_minutes) || 25;
      const availableSteps = (task.steps || []).filter(item => !item.done).sort((a, b) => Number(a.minutes) - Number(b.minutes));
      const exactStep = availableSteps.find(item => Number(item.minutes || 15) <= minutes);
      const step = exactStep || availableSteps[0] || null;
      const wholeFits = duration <= minutes;
      if (!wholeFits && !step && !task.ai_tip) return null;
      const fit = wholeFits ? 35 + (minutes - duration) / Math.max(minutes, 1) * 20 : 32 + (minutes - Number(step?.minutes || 15)) / Math.max(minutes, 1) * 10;
      const energyFit = 20 - Math.abs(Number(task.energy_required || 3) - Number(energy || profile.energy_level || 3)) * 8;
      const mood = Number(profile.mood_level || 3);
      const moodFit = mood <= 2 && Number(task.energy_required || 3) >= 4 ? -10 : mood >= 4 && Number(task.energy_required || 3) >= 4 ? 4 : 0;
      const priority = task.priority === 'high' ? 18 : task.priority === 'normal' ? 9 : 0;
      const risk = riskForTask(task, tasks, profile).risk_score / 8;
      const unscheduled = task.scheduled_at ? 0 : 6;
      const focusStep = wholeFits ? null : step ? { ...step, title: Number(step.minutes || 15) > minutes ? `Поработай ${minutes} минут над шагом: ${step.title}` : step.title, minutes: Math.min(minutes, Number(step.minutes) || 15) } : { id: `focus-${task.id}`, title: `Первые ${minutes} минут: ${task.ai_tip}`, minutes };
      return { task, step: focusStep, score: fit + energyFit + moodFit + priority + risk + unscheduled };
    }).filter(row => row && row.score > 0).sort((a, b) => b.score - a.score).slice(0, 5).map(row => ({ ...row.task, suggested_step: row.step || null, suggested_minutes: row.step ? Number(row.step.minutes) : Number(row.task.estimated_minutes) || Number(profile.preferred_focus_minutes) || 25, match_score: Math.round(row.score) }));
}
