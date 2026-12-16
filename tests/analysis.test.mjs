import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, clusterQueries, mergeQueries, pageKind } from '../app/seo/analysis.mjs';
import { demoCrawl, demoGsc, demoMetrika, demoTopvisor, demoWebmaster, demoWordstat } from '../app/seo/sources/demo.mjs';
import { stems } from '../app/seo/util.mjs';

test('леммы: разные формы слова дают одну основу', () => {
  assert.deepEqual(stems('продвижение сайтов'), stems('продвижения сайта'));
  assert.deepEqual(stems('перелинковка'), stems('перелинковку'));
});

test('кластеризация по общим смысловым словам', () => {
  const queries = ['внутренняя перелинковка сайта', 'перелинковка страниц сайта', 'как сделать перелинковку', 'продвижение сайта по трафику',
    'оплата за трафик seo', 'продвижение сайта статьями', 'статьи для seo продвижения', 'коммерческие факторы ранжирования', 'коммерческие факторы яндекс',
    'поведенческие факторы яндекс', 'улучшение поведенческих факторов', 'индексация сайта в яндексе', 'ускорить индексацию сайта']
    .map((q, i) => ({ q, demand: 1000 - i * 10 }));
  const clusters = clusterQueries(queries).map((cluster) => cluster.queries.map((item) => item.q).sort());
  const find = (q) => clusters.find((list) => list.includes(q));
  assert.equal(find('как сделать перелинковку'), find('внутренняя перелинковка сайта'));
  assert.equal(find('оплата за трафик seo'), find('продвижение сайта по трафику'));
  assert.notEqual(find('продвижение сайта статьями'), find('продвижение сайта по трафику'));
  assert.equal(find('коммерческие факторы яндекс'), find('коммерческие факторы ранжирования'));
  assert.notEqual(find('поведенческие факторы яндекс'), find('коммерческие факторы ранжирования'));
  assert.notEqual(find('индексация сайта в яндексе'), find('поведенческие факторы яндекс'));
});

test('слияние источников: позиция Топвизора важнее GSC, спрос — из Вордстата', () => {
  const [item] = mergeQueries({
    gsc: { rows: [{ q: 'Септик  купить', url: 'https://a.ru/x/', impressions: 100, clicks: 5, position: 7.2 }] },
    topvisor: { positions: [{ q: 'септик купить', position: 4, url: 'https://a.ru/y/' }] },
    wordstat: { demand: [{ q: 'септик купить', freq: 900 }] },
  });
  assert.equal(item.q, 'септик купить');
  assert.equal(item.position, 4);
  assert.equal(item.url, 'https://a.ru/y/');
  assert.equal(item.demand, 900);
});

test('тип страницы по адресу', () => {
  assert.equal(pageKind('https://a.ru/'), 'home');
  assert.equal(pageKind('https://a.ru/blog/'), 'category');
  assert.equal(pageKind('https://a.ru/blog/statya/'), 'article');
  assert.equal(pageKind('https://a.ru/uslugi/montazh/'), 'service');
  assert.equal(pageKind('https://a.ru/stati/x/', '/stati/'), 'article');
});

test('демо-анализ детерминирован, помечен и даёт все статусы', () => {
  const run = () => analyze({ crawl: demoCrawl('ampseo.ru'), metrika: demoMetrika('ampseo.ru'), gsc: demoGsc('ampseo.ru'), webmaster: demoWebmaster('ampseo.ru'),
    topvisor: demoTopvisor('ampseo.ru'), wordstat: demoWordstat('ampseo.ru') });
  const first = run();
  assert.deepEqual(run().summary, first.summary);
  assert.equal(first.source, 'demo');
  assert.ok(Object.values(first.summary.sources).every((value) => value === 'demo'));
  for (const status of ['need_article', 'strengthen', 'covered']) assert.ok(first.clusters.some((item) => item.status === status), status);
  for (const cluster of first.clusters) {
    if (cluster.status === 'need_article') assert.equal(cluster.landingUrl, '');
    if (cluster.status === 'covered') assert.ok(cluster.position <= 10);
    if (cluster.status === 'strengthen') assert.ok(cluster.landingUrl && (cluster.position === null || cluster.position > 10));
  }
  assert.ok(first.summary.pages > 15 && first.summary.queries > 20 && first.summary.orphans >= 1);
  assert.ok(first.pages.every((page) => typeof page.inlinks === 'number'));
  const other = analyze({ crawl: demoCrawl('klimat-kom.com'), gsc: demoGsc('klimat-kom.com') });
  assert.ok(other.clusters.some((item) => /кондицион/.test(item.name.toLowerCase())));
  assert.equal(other.summary.sources.metrika, 'off');
});
