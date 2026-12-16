import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler, nextFreeSlot, upcomingSlots } from '../app/seo/scheduler.mjs';

// Ср 9 декабря 2026, 08:00 UTC = 11:00 Москва, 13:00 Екатеринбург
const now = Date.parse('2026-12-09T08:00:00Z');
const site = { publishDays: [1, 3, 5], publishTime: '10:00', perWeek: 3 };

test('слоты считаются в часовом поясе проекта', () => {
  assert.deepEqual(upcomingSlots(site, 'Europe/Moscow', now, 3), ['2026-12-11T10:00', '2026-12-14T10:00', '2026-12-16T10:00']);
  assert.deepEqual(upcomingSlots({ ...site, publishTime: '12:00' }, 'Europe/Moscow', now, 1), ['2026-12-09T12:00']);
  assert.deepEqual(upcomingSlots({ ...site, publishTime: '12:00' }, 'Asia/Yekaterinburg', now, 1), ['2026-12-11T12:00']);
});

test('квота perWeek — на календарную неделю ISO: учитываются занятые слоты, прошедшие пустые — нет', () => {
  const slots = upcomingSlots({ ...site, publishDays: [1, 2, 3, 4, 5], perWeek: 2 }, 'Europe/Moscow', Date.parse('2026-12-06T08:00:00Z'), 4);
  assert.deepEqual(slots, ['2026-12-07T10:00', '2026-12-08T10:00', '2026-12-14T10:00', '2026-12-15T10:00']);
  assert.equal(nextFreeSlot(site, 'Europe/Moscow', ['2026-12-11T10:00'], now), '2026-12-14T10:00');
  // Пн 14.12 12:00 MSK, perWeek=1: прошедший понедельничный слот не съедает квоту — ближайший среда этой же недели.
  const monday = Date.parse('2026-12-14T09:00:00Z');
  assert.equal(nextFreeSlot({ ...site, perWeek: 1 }, 'Europe/Moscow', [], monday), '2026-12-16T10:00');
  // Уже опубликованная на этой неделе статья занимает квоту — следующая только на следующей неделе.
  assert.equal(nextFreeSlot({ ...site, perWeek: 1 }, 'Europe/Moscow', ['2026-12-14T10:00'], monday), '2026-12-21T10:00');
  // Утверждённая «сейчас» в нестандартное время тоже считается в неделю.
  assert.equal(nextFreeSlot({ ...site, perWeek: 1 }, 'Europe/Moscow', ['2026-12-14T11:37'], monday), '2026-12-21T10:00');
});

test('переход на летнее время не выкидывает день', () => {
  // Europe/Berlin: 28.03.2027 (вс) переход на летнее время. Ежедневные слоты 23:30 с 26.03.
  const slots = upcomingSlots({ publishDays: [1, 2, 3, 4, 5, 6, 7], publishTime: '23:30', perWeek: 7 }, 'Europe/Berlin', Date.parse('2027-03-26T12:00:00Z'), 5);
  assert.deepEqual(slots, ['2027-03-26T23:30', '2027-03-27T23:30', '2027-03-28T23:30', '2027-03-29T23:30', '2027-03-30T23:30']);
});

test('планировщик: публикует просроченные, утверждает в auto, пополняет очередь, не идёт дважды', async () => {
  const log = [];
  let release;
  const service = {
    sites: () => [{ projectId: 'p', enabled: true, mode: 'auto', perWeek: 3, timeZone: 'Europe/Moscow' }, { projectId: 'off', enabled: false, mode: 'auto', perWeek: 3, timeZone: 'Europe/Moscow' }],
    dueArticles: (pid, wall) => { log.push(['due', wall]); return [{ id: 'a1' }]; },
    publish: (id) => log.push(['publish', id]),
    reviewArticles: () => [{ id: 'a2' }],
    approveSlot: (row) => log.push(['approve', row.id]),
    analysisState: () => ({ status: 'ready', startedAt: new Date(now).toISOString() }),
    startAnalysis: () => log.push(['analysis']),
    queueState: () => ({ active: 1, createdToday: 0 }),
    plan: async (pid, count) => { log.push(['plan', count]); await new Promise((resolve) => { release = resolve; }); },
  };
  const scheduler = createScheduler(service, { clock: () => now, log: { error() {} } });
  assert.equal(await scheduler.tick(), true);
  // Выключенный сайт: публикуются только утверждённые человеком статьи, без автоутверждения и генерации.
  assert.deepEqual(log, [['due', '2026-12-09T11:00'], ['publish', 'a1'], ['approve', 'a2'], ['plan', 2], ['due', '2026-12-09T11:00'], ['publish', 'a1']]);
  release?.();
});
