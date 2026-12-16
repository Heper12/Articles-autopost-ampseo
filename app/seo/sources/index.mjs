import { demoGsc, demoMetrika, demoTopvisor, demoWebmaster, demoWordstat } from './demo.mjs';
import { gscCheck, gscReal } from './gsc.mjs';
import { metrikaCheck, metrikaReal } from './metrika.mjs';
import { topvisorCheck, topvisorReal } from './topvisor.mjs';
import { webmasterCheck, webmasterReal } from './webmaster.mjs';
import { wordstatCheck, wordstatReal } from './wordstat.mjs';
import { demoForced } from '../util.mjs';

export { crawl } from './crawler.mjs';

export const sources = {
  metrika: { real: metrikaReal, check: metrikaCheck, demo: demoMetrika },
  gsc: { real: gscReal, check: gscCheck, demo: demoGsc },
  webmaster: { real: webmasterReal, check: webmasterCheck, demo: demoWebmaster },
  // Топвизор необязателен: при сбое — без позиций (source 'error'), без демо-подмены и без блокировки публикации.
  topvisor: { real: topvisorReal, check: topvisorCheck, demo: demoTopvisor, noDemoOnFail: { positions: [], date: null, fresh: false } },
  wordstat: { real: wordstatReal, check: wordstatCheck, demo: demoWordstat, optional: true },
};

// Не подключён — 'off' (источник не участвует). Демо подмешивается только при SEO_DEMO=1
// или при сбое уже настроенного источника (failed:true — такое демо блокирует реальную публикацию).
export async function load(kind, connection, domain, options = {}) {
  const source = sources[kind];
  if (demoForced()) return { ...source.demo(domain), fallback: 'Включён демо-режим (SEO_DEMO=1).' };
  if (!connection?.secret) return { source: 'off', fallback: 'Источник не подключён.' };
  try {
    return await source.real(connection, options);
  } catch (error) {
    if (source.noDemoOnFail) return { ...source.noDemoOnFail, source: 'error', fallback: `${error.message || 'Источник недоступен.'} Анализ идёт без этого источника.` };
    return { ...source.demo(domain), fallback: error.message || 'Источник недоступен.', failed: true };
  }
}
