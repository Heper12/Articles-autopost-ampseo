// Детерминированный «мир» демо-данных по домену. Каждый источник берёт из него свою часть
// и помечает результат source:'demo'. Реальными эти данные никогда не выдаются.
import { hostOf, isoDate, rng } from '../util.mjs';

const verticals = [
  {
    match: /seo|amp|prodvig|promo|reklam|market/,
    services: [
      ['prodvizhenie-sajtov', 'Продвижение сайтов в Екатеринбурге', ['продвижение сайтов', 'продвижение сайтов екатеринбург', 'seo продвижение сайта', 'раскрутка сайта', 'продвижение сайта в топ']],
      ['seo-audit', 'SEO-аудит сайта', ['seo аудит сайта', 'аудит сайта цена', 'технический аудит сайта']],
      ['kontekstnaya-reklama', 'Контекстная реклама в Яндекс Директ', ['настройка яндекс директ', 'контекстная реклама екатеринбург', 'ведение яндекс директ']],
      ['sozdanie-sajtov', 'Создание сайтов под ключ', ['создание сайта под ключ', 'разработка сайта екатеринбург', 'создание сайта цена']],
      ['prodvizhenie-internet-magazina', 'Продвижение интернет-магазина', ['продвижение интернет магазина', 'seo интернет магазина']],
      ['prodvizhenie-v-yandeks-kartah', 'Продвижение в Яндекс Картах', ['продвижение в яндекс картах', 'продвижение организации в яндекс бизнес']],
    ],
    articles: [
      ['kak-vybrat-seo-podryadchika', 'Как выбрать SEO-подрядчика и не ошибиться', ['как выбрать seo подрядчика', 'как выбрать seo агентство']],
      ['skolko-stoit-prodvizhenie', 'Сколько стоит продвижение сайта в 2026 году', ['сколько стоит продвижение сайта', 'стоимость seo продвижения']],
      ['chto-takoe-semanticheskoe-yadro', 'Что такое семантическое ядро', ['семантическое ядро сайта', 'сбор семантического ядра']],
    ],
    gaps: [
      ['коммерческие факторы ранжирования', 'коммерческие факторы яндекс', 'коммерческие факторы ранжирования сайта'],
      ['поведенческие факторы яндекс', 'улучшение поведенческих факторов'],
      ['внутренняя перелинковка сайта', 'перелинковка страниц сайта', 'как сделать перелинковку'],
      ['продвижение сайта по трафику', 'оплата за трафик seo'],
      ['продвижение медицинского сайта', 'seo для медицинского центра'],
      ['ускорить индексацию сайта', 'индексация сайта в яндексе', 'почему сайт не индексируется'],
      ['как написать title и description', 'мета теги title description'],
      ['продвижение сайта статьями', 'статьи для seo продвижения'],
    ],
  },
  {
    match: /klimat|kondic|conditioner|ventil|teplo/,
    services: [
      ['ustanovka-kondicionerov', 'Установка кондиционеров в Екатеринбурге', ['установка кондиционера', 'установка кондиционера екатеринбург', 'монтаж сплит системы']],
      ['kupit-kondicioner', 'Кондиционеры и сплит-системы', ['купить кондиционер', 'сплит система купить екатеринбург', 'кондиционер инверторный']],
      ['obsluzhivanie-kondicionerov', 'Обслуживание и чистка кондиционеров', ['чистка кондиционера', 'обслуживание кондиционеров', 'заправка кондиционера фреоном']],
      ['ventilyaciya', 'Монтаж вентиляции', ['монтаж вентиляции', 'приточная вентиляция в квартиру']],
    ],
    articles: [
      ['kak-vybrat-kondicioner', 'Как выбрать кондиционер для квартиры', ['как выбрать кондиционер', 'какой кондиционер выбрать для квартиры']],
      ['inverter-ili-obychnyj', 'Инверторный или обычный кондиционер', ['инверторный или обычный кондиционер']],
    ],
    gaps: [
      ['кондиционер не охлаждает', 'почему кондиционер не холодит'],
      ['мощность кондиционера на площадь', 'расчет мощности кондиционера'],
      ['кондиционер на обогрев зимой', 'можно ли обогревать кондиционером'],
      ['шумит кондиционер', 'уровень шума кондиционера'],
      ['бризер или приточная вентиляция', 'бризер в квартиру'],
      ['установка кондиционера без внешнего блока', 'мобильный кондиционер'],
    ],
  },
  {
    match: /sept|santeh|kanaliz|voda|bur/,
    services: [
      ['septiki', 'Септики для частного дома', ['септик для частного дома', 'купить септик екатеринбург', 'септик под ключ']],
      ['montazh-septika', 'Монтаж септика под ключ', ['монтаж септика', 'установка септика цена', 'установка септика екатеринбург']],
      ['lokalnye-ochistnye', 'Локальные очистные сооружения', ['локальные очистные сооружения', 'станция биологической очистки']],
      ['obsluzhivanie-septika', 'Обслуживание септиков', ['обслуживание септика', 'чистка септика']],
    ],
    articles: [
      ['kak-vybrat-septik', 'Как выбрать септик для дачи', ['как выбрать септик', 'какой септик лучше для дачи']],
      ['septik-dlya-glinistogo-grunta', 'Септик для глинистого грунта', ['септик для глинистого грунта']],
    ],
    gaps: [
      ['септик при высоком уровне грунтовых вод', 'септик высокие грунтовые воды'],
      ['запах от септика', 'почему пахнет септик'],
      ['септик зимой замерзает', 'утепление септика на зиму'],
      ['сколько стоит септик с установкой', 'цена септика под ключ'],
      ['септик или выгребная яма', 'выгребная яма для частного дома'],
      ['бактерии для септика', 'биопрепараты для септика'],
    ],
  },
  {
    match: /./,
    services: [
      ['remont-kvartir', 'Ремонт квартир под ключ', ['ремонт квартир под ключ', 'ремонт квартиры екатеринбург', 'ремонт квартиры цена']],
      ['dizajn-interera', 'Дизайн интерьера', ['дизайн интерьера квартиры', 'дизайн проект квартиры цена']],
      ['remont-vannoj', 'Ремонт ванной комнаты', ['ремонт ванной под ключ', 'ремонт санузла цена']],
      ['otdelka-novostroek', 'Отделка новостроек', ['ремонт в новостройке', 'отделка квартиры в новостройке']],
    ],
    articles: [
      ['smeta-na-remont', 'Как составить смету на ремонт', ['смета на ремонт квартиры']],
      ['etapy-remonta', 'Этапы ремонта квартиры по порядку', ['этапы ремонта квартиры', 'с чего начать ремонт квартиры']],
    ],
    gaps: [
      ['сколько стоит ремонт квартиры за квадратный метр', 'стоимость ремонта за м2'],
      ['черновая и чистовая отделка', 'что входит в черновую отделку'],
      ['какой ламинат выбрать', 'ламинат или кварцвинил'],
      ['шумоизоляция квартиры', 'шумоизоляция стен в квартире'],
      ['сроки ремонта квартиры', 'сколько длится ремонт квартиры'],
      ['договор на ремонт квартиры', 'как принять ремонт квартиры'],
    ],
  },
];

const ctr = (position) => position <= 1 ? 0.28 : position <= 3 ? 0.15 : position <= 5 ? 0.08 : position <= 10 ? 0.03 : position <= 20 ? 0.008 : 0.002;
const cache = new Map();

export function demoWorld(domain) {
  const host = hostOf(domain) || 'example.ru';
  if (cache.has(host)) return cache.get(host);
  const random = rng(host);
  const between = (min, max) => Math.round(min + random() * (max - min));
  const vertical = verticals.find((item) => item.match.test(host));
  const origin = `https://${host}`;
  const pages = [];
  const links = [];
  const page = (path, title, h1, kind, depth, wordsRange) => {
    const item = { url: origin + path, title, h1, kind, depth, words: between(...wordsRange) };
    pages.push(item);
    return item;
  };
  const home = page('/', `${vertical.services[0][1]} — ${host}`, vertical.services[0][1], 'home', 0, [450, 900]);
  const services = page('/uslugi/', 'Услуги', 'Наши услуги', 'category', 1, [150, 300]);
  const blog = page('/blog/', 'Статьи и советы', 'Блог', 'category', 1, [120, 260]);
  const extra = ['o-kompanii|О компании', 'ceny|Цены', 'kontakty|Контакты', 'portfolio|Портфолио', 'otzyvy|Отзывы'].map((pair) => {
    const [slug, title] = pair.split('|');
    return page(`/${slug}/`, title, title, 'other', 1, [120, 600]);
  });
  const servicePages = vertical.services.map(([slug, title, queries]) => ({ page: page(`/uslugi/${slug}/`, title, title, 'service', 2, [600, 1800]), queries }));
  const articlePages = vertical.articles.map(([slug, title, queries]) => ({ page: page(`/blog/${slug}/`, title, title, 'article', 2, [900, 2400]), queries }));
  for (let i = 1; i <= 6; i += 1) page(`/portfolio/proekt-${i}/`, `Проект №${i}`, `Кейс: проект №${i}`, 'other', 2, [200, 700]);
  const link = (from, to, anchor) => links.push({ from: from.url, to: to.url, anchor });
  for (const target of [services, blog, ...extra]) link(home, target, target.h1);
  servicePages.forEach(({ page: target, queries }) => { link(home, target, queries[0]); link(services, target, target.h1); });
  articlePages.slice(0, -1).forEach(({ page: target }) => link(blog, target, target.h1)); // последняя статья — «сирота»
  articlePages.forEach(({ page: from }, index) => {
    const target = servicePages[index % servicePages.length];
    link(from, target.page, target.queries[0]);
  });
  servicePages.forEach(({ page: from }, index) => {
    link(from, extra[1], 'цены');
    link(from, servicePages[(index + 1) % servicePages.length].page, servicePages[(index + 1) % servicePages.length].queries[0]);
  });
  for (const from of pages) if (from !== extra[2]) link(from, extra[2], 'Контакты');
  pages.filter((item) => item.url.includes('/portfolio/proekt-')).forEach((target) => link(extra[3], target, target.h1));

  const queries = [];
  const add = (q, url, freq, position) => queries.push({ q, url, freq, position });
  servicePages.forEach(({ page: target, queries: list }, index) => list.forEach((q, n) => {
    const weak = index % 3 === 2; // каждая третья услуга — на второй-третьей странице выдачи
    add(q, target.url, n === 0 ? between(1500, 9000) : between(150, 1400), weak ? between(11, 28) : between(1, 9) + (n ? between(0, 4) : 0));
  }));
  articlePages.forEach(({ page: target, queries: list }) => list.forEach((q, n) => add(q, target.url, n === 0 ? between(400, 2600) : between(90, 700), between(4, 34))));
  vertical.gaps.forEach((list) => list.forEach((q, n) => add(q, '', n === 0 ? between(300, 3200) : between(60, 900), null)));
  const visits = Math.round(queries.reduce((sum, item) => sum + (item.position ? item.freq * ctr(item.position) : 0), 0) * 1.6);
  const world = { host, origin, pages, links, queries, visits, date: isoDate(3), home };
  cache.set(host, world);
  return world;
}

export function demoCrawl(domain) {
  const world = demoWorld(domain);
  return { source: 'demo', pages: world.pages.map(({ kind, ...page }) => ({ ...page })), links: world.links.map((item) => ({ ...item })) };
}

export function demoGsc(domain) {
  const world = demoWorld(domain);
  const random = rng(world.host + ':gsc');
  return {
    source: 'demo',
    rows: world.queries.filter((item) => item.position).map((item) => {
      const impressions = Math.round(item.freq * (0.6 + random() * 0.5));
      const position = Math.round((item.position + random() * 1.6 - 0.8) * 10) / 10;
      return { q: item.q, url: item.url, impressions, clicks: Math.round(impressions * ctr(position)), position: Math.max(1, position) };
    }),
  };
}

export function demoWebmaster(domain) {
  const world = demoWorld(domain);
  const random = rng(world.host + ':wm');
  return {
    source: 'demo',
    indexed: world.pages.length - 2,
    queries: world.queries.map((item) => {
      const position = item.position ? item.position + Math.round(random() * 2 - 1) : 28 + Math.round(random() * 30);
      const shows = Math.round(item.freq * (item.position ? 0.9 : 0.05 + random() * 0.08));
      return { q: item.q, shows, clicks: Math.round(shows * ctr(position)), position: Math.max(1, position) };
    }),
  };
}

export function demoTopvisor(domain) {
  const world = demoWorld(domain);
  return {
    source: 'demo', date: world.date, fresh: true,
    positions: world.queries.filter((item) => item.position).map((item) => ({ q: item.q, position: item.position, url: item.url, date: world.date })),
  };
}

export function demoMetrika(domain) {
  const world = demoWorld(domain);
  const random = rng(world.host + ':metrika');
  const weights = world.pages.map((page) => (page.kind === 'home' ? 6 : page.kind === 'service' ? 3 : page.kind === 'article' ? 2 : 0.4) * (0.5 + random()));
  const total = weights.reduce((a, b) => a + b, 0);
  return { source: 'demo', visits30d: world.visits, pages: world.pages.map((page, i) => ({ url: page.url, visits: Math.round(world.visits * weights[i] / total) })) };
}

export function demoWordstat(domain) {
  const world = demoWorld(domain);
  return { source: 'demo', demand: world.queries.map((item) => ({ q: item.q, freq: item.freq })) };
}
