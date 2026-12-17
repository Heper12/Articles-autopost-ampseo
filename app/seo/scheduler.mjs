// Планировщик статей: слоты публикации в часовом поясе проекта, очередь на утверждение, автопостинг.
import { wallMinute } from '../time-zone.mjs';

const day = 86_400_000;

function isoWeekday(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
}
function weekKey(date) {
  const [y, m, d] = date.split('-').map(Number);
  const time = Date.UTC(y, m - 1, d);
  return new Date(time - (isoWeekday(date) - 1) * day).toISOString().slice(0, 10);
}

function addDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// Ближайшие свободные слоты «YYYY-MM-DDTHH:MM» (стеночное время пояса проекта). Даты перебираются по календарю
// (без прибавления 24 ч — переходы на летнее время не сдвигают дни). Квота perWeek — на календарную неделю ISO:
// в неё входят уже занятые слоты (утверждённые и опубликованные статьи этой недели), прошедшие пустые — нет.
export function upcomingSlots(site, timeZone, now = Date.now(), count = 6, occupied = [], horizonDays = 35) {
  const nowWall = wallMinute(now, timeZone);
  const days = new Set(site.publishDays);
  const taken = new Set(occupied);
  const used = new Map();
  for (const slot of taken) used.set(weekKey(slot.slice(0, 10)), (used.get(weekKey(slot.slice(0, 10))) || 0) + 1);
  const slots = [];
  for (let i = 0; i <= horizonDays && slots.length < count; i += 1) {
    const date = addDays(nowWall.slice(0, 10), i);
    if (!days.has(isoWeekday(date))) continue;
    const slot = `${date}T${site.publishTime}`;
    if (slot <= nowWall || taken.has(slot)) continue;
    const week = weekKey(date);
    if ((used.get(week) || 0) >= site.perWeek) continue;
    used.set(week, (used.get(week) || 0) + 1);
    slots.push(slot);
  }
  return slots;
}

export function nextFreeSlot(site, timeZone, occupied, now = Date.now()) {
  return upcomingSlots(site, timeZone, now, 1, occupied, 400)[0] || null;
}

// service: {sites(), dueArticles(pid, nowWall), reviewArticles(pid), approveSlot(article), publish(id), queueState(pid), plan(pid, count), analysisState(pid), startAnalysis(pid)}
export function createScheduler(service, { interval = 60_000, clock = Date.now, log = console } = {}) {
  let running = false;
  let timer = null;
  async function tick() {
    if (running) return false;
    running = true;
    try {
      for (const site of service.sites()) {
        try {
          // Утверждённые человеком статьи выходят в свой слот всегда; всё остальное — только при включённом автопостинге.
          const nowWall = wallMinute(clock(), site.timeZone);
          for (const article of service.dueArticles(site.projectId, nowWall)) service.publish(article.id);
          if (!site.enabled) continue;
          // Статья без картинок пропускается (ждёт картинок), остальные идут дальше; нет свободных слотов — стоп.
          if (site.mode === 'auto') for (const article of service.reviewArticles(site.projectId)) { try { service.approveSlot(article); } catch (error) { if (error?.code === 'no_images') continue; break; } }
          const analysis = service.analysisState(site.projectId);
          if (site.mode === 'auto' && (!analysis || (analysis.status !== 'running' && clock() - Date.parse(analysis.startedAt) > 7 * day))) {
            service.startAnalysis(site.projectId);
            continue;
          }
          if (analysis?.status !== 'ready') continue;
          const { active, createdToday } = service.queueState(site.projectId);
          const need = Math.min(site.perWeek - active, site.perWeek - createdToday);
          if (need > 0) service.plan(site.projectId, need);
        } catch (error) {
          log.error?.(`SEO-планировщик: проект ${site.projectId}: ${error.message}`);
        }
      }
      return true;
    } finally {
      running = false;
    }
  }
  return {
    tick,
    start() {
      if (timer || process.env.SEO_SCHEDULER === '0') return;
      timer = setInterval(() => void tick(), interval);
      timer.unref();
      setTimeout(() => void tick(), 5_000).unref();
    },
    stop() { clearInterval(timer); timer = null; },
  };
}
