# V2: связь с разделами статей сайтов, WP-плагин, ИИ-ключи в кабинете, редизайн

## 1. Цель публикации (target) — вместо одного «раздела статей»
Для каждого сайта настраивается **цель публикации** (`site.target`), выбирается мастером в «Доступы и настройки»:
- `wp-posts` — WordPress, стандартный `post` (+ рубрика/метки).
- `wp-cpt-existing` — WordPress, существующий тип записей сайта (выбор из списка `wp post-type list --public=1`), его таксономия, шаблон.
- `wp-plugin` — WordPress, тип записей плагина «AMP Content» (`amp_article`, слаг раздела настраивается: /stati/, /poleznoe/…), когда `post` занят.
- `modx-parent` — MODX, существующий раздел-родитель (выбор из дерева ресурсов по SSH), шаблон, TV.
- `static-dir` — статический сайт, каталог раздела + шаблон страницы статьи, взятый с существующей статьи (с маркерами).
- `hook` — **кастомный хук** для любых CMS: сервис вызывает команду на сервере по SSH (`<hook> publish` с JSON статьи в stdin) либо POST на URL приёмника (`amp-receiver.php`, подпись HMAC-SHA256 заголовком `X-AMP-Signature`, ответ JSON `{url, remoteId}`). Контракт хука описан в `docs/integration/HOOK_CONTRACT.md` с примером на PHP.

**Автоопределение** (кнопка «Найти раздел статей»): по SSH определить CMS (wp-config.php / core/config MODX / иначе static), для WP — список типов записей, занят ли `post` (есть ли записи и используется ли он темой под другое — показываем статистику и даём выбрать), для MODX — кандидаты-родители (alias blog/stati/articles/news/poleznoe), для static — каталоги с ≥3 похожими статьями; плюс по sitemap — URL-паттерны разделов. Результат — предложение цели, пользователь подтверждает.

Новые статьи сервиса помечаются (`amp_id` в мета/TV/HTML-комментарии), повторная публикация обновляет ту же запись. Существующие статьи сайта сервис **читает** (для перелинковки и чтобы не дублировать темы), но не правит.

## 2. WordPress-плагин «AMP Content» (`integrations/wordpress/amp-content/`)
- Регистрирует CPT `amp_article` (только если выбран режим wp-plugin; слаг и названия настраиваются на странице настроек плагина), таксономию `amp_topic`, архив, поддержку title/editor/thumbnail/excerpt.
- **Обязательные защищённые поля** (meta, `amp_` префикс): `amp_id`, `amp_cluster`, `amp_keywords`, `amp_links` (JSON), `amp_revision`, `amp_checksum`, `amp_meta_title`, `amp_meta_description`, `amp_hero_id`, `amp_source` = 'amp-content'. В админке — только чтение (метабокс «Данные AMP Content», без полей ввода); изменение через REST/обычное сохранение блокируется (`update_post_metadata`/`register_post_meta` с `auth_callback` false, кроме токена сервиса); удаление поля невозможно. Запись нельзя сменить тип/слаг вручную без предупреждения.
- **Можно менять** (не ломая связь): вёрстку — через шаблоны темы `single-amp_article.php`, `archive-amp_article.php`, `template-parts/amp-content/*.php` (переопределение как в WooCommerce: плагин ищет в теме, иначе свой шаблон), CSS, расположение блоков, хлебные крошки, виджеты; текст статьи редактор может править — правка фиксируется (checksum не совпал → в сервисе статья помечается «изменена на сайте», сервис не перезапишет без подтверждения).
- **SEO**: мета title/description пишутся в Yoast/RankMath, если установлены, иначе плагин выводит сам.
- **Приём от сервиса**: REST-маршрут `amp-content/v1/articles` (POST/PUT/GET статус) с авторизацией по ключу (Application Password или собственный токен из настроек плагина, HMAC), загрузка обложки и hero в медиатеку; альтернативно — через WP-CLI по SSH (`wp amp-content publish`).
- Страница настроек: токен, слаг раздела, режим, проверка связи, журнал последних публикаций.
- Документ `integrations/wordpress/amp-content/RULES.md` — правила для верстальщика и контент-менеджера: что можно (шаблоны, стили, порядок блоков, правка текста с пометкой), что нельзя (менять/удалять поля amp_*, менять тип записи, слаг без перенастройки, удалять плагин без экспорта), как перенести на другой домен/тему, как вернуть статьи в стандартный `post`.
- Плагин: PHP 7.4+, WP 5.8+, без внешних зависимостей, `uninstall.php` не удаляет статьи. Архив `amp-content.zip` для установки через админку.

## 3. ИИ и ключи — в личном кабинете
Новый раздел «ИИ и ключи» (общий для кабинета, admin): провайдер (Z.AI), API-ключ (шифруется, показывается только «сохранён ••••1234»), адрес API (обычный / Coding Plan), модель текстов (по умолчанию glm-5.3), глубина рассуждения, лимит ответа, картинки (вкл/выкл, модель, месячный лимит), кнопка «Проверить ключ» (тестовый запрос). Хранение в БД (`app_settings`, секреты AES-GCM как в seo/crypto). Env остаётся как запасной вариант, но кабинет главнее. Используется и модулем статей, и старым генератором пакетов.

## 4. Редизайн UI/UX
- Новая палитра (современная, спокойная, хорошо читаемая; не обязательно фиолетовая), токены в одном месте, светлая тема; аккуратная типографика (Inter/Manrope с кириллицей).
- Исправить: вылезание текста за контейнеры (длинные URL, домены, заголовки — `overflow-wrap:anywhere`, `min-width:0`, обрезка с title), «скачущие» блоки (резерв высоты под загрузку, скелетоны, фиксированные размеры картинок, без сдвигов при опросе статуса), непоследовательные отступы.
- Инструкции и подсказки — короткими шагами, с нумерацией, раскрывающиеся «Как подключить …» с пошаговыми пунктами вместо длинных абзацев.
- Мастер подключения сайта: 1) сайт и доступ → 2) цель публикации (автоопределение) → 3) источники данных → 4) режим.

## 5. Контракт API v2 (для интерфейса)
Все маршруты — только admin, JSON, ошибки как раньше: `{ "error": "текст для человека" }` + HTTP-код. Новые поля в старых ответах только добавлены, старые не удалены (`site.cms` остаётся, вычисляется из `target.type`).

### 5.1 Цель публикации
Объект `target` (в `GET /api/seo/projects/:pid` → `site.target`, и ответ `PUT .../target`):
```json
{ "type": "wp-plugin", "label": "WordPress · плагин AMP Content", "configured": true,
  "settings": { "transport": "rest", "restUrl": "https://site.ru/wp-json/amp-content/v1", "sectionSlug": "stati" },
  "hasSecret": true, "checkedAt": "2026-12-10T10:00:00.000Z", "status": "connected|error|unchecked", "error": "" }
```
`type` = `""` (не настроена → тестовая публикация) | `wp-posts` | `wp-cpt-existing` | `wp-plugin` | `modx-parent` | `static-dir` | `hook`.
`settings` по типам (все поля необязательны, кроме отмеченных *):
| type | settings | секрет (`secret`) |
|---|---|---|
| `wp-posts` | `category` (слаг рубрики), `tags` (строка через запятую), `wp` (путь к wp-cli, по умолч. `wp`) | — |
| `wp-cpt-existing` | `postType`*, `taxonomy`, `term`, `wp` | — |
| `wp-plugin` | `transport`: `rest`\|`cli`*, `restUrl` (для rest*), `sectionSlug`, `wp` | токен плагина (для rest*) |
| `modx-parent` | `parentId`*, `templateId`, `coverTv`, `php` | — |
| `static-dir` | `dir`* (каталог раздела от корня сайта, `/blog/`), `templateFrom` (путь к существующей статье от корня, напр. `/blog/old/index.html`; пусто → встроенный шаблон) | — |
| `hook` | `transport`: `ssh`\|`http`*, `command` (для ssh*, напр. `/home/u/amp-hook`), `url` (для http*, https) | HMAC-секрет (для http*) |

- `PUT /api/seo/projects/:pid/target` — тело `{ type, settings, secret? }` (`secret`: строка — заменить, `null` — удалить, нет поля — оставить). Ответ: `target`. 400 — текст ошибки поля.
- `POST /api/seo/projects/:pid/target/check` — проверка связи с целью (SSH + wp-cli/плагин/хук `ping`). Ответ: `target` + `note`.
- `POST /api/seo/projects/:pid/detect-target` — автоопределение по SSH (нужен SSH; 400 без него). Ответ:
```json
{ "cms": "wordpress|modx|static|unknown", "webRoot": "/var/www/site", "webRootDetected": true,
  "candidates": [ { "type": "wp-plugin", "settings": { "transport": "cli", "sectionSlug": "stati" }, "title": "Отдельный раздел через плагин",
     "why": ["Тип post уже используется темой под «Новости» (37 записей)"], "recommended": true, "stats": { "posts": 37 } } ],
  "postTypes": [ { "name": "post", "label": "Записи", "count": 37 } ],
  "modxParents": [ { "id": 5, "pagetitle": "Статьи", "alias": "stati", "children": 12 } ],
  "staticDirs": [ { "dir": "/blog/", "pages": 8, "sample": "/blog/kak-vybrat/index.html" } ],
  "sitemapSections": [ { "path": "/blog/", "count": 14 } ], "notes": ["…"] }
```
Кандидаты отсортированы, у одного `recommended: true`. Пользователь выбирает — интерфейс отправляет `PUT .../target` с его `type`/`settings`.

### 5.2 Статьи: связь с сайтом
В объект статьи добавлены: `remoteId` (ID записи/ресурса/путь на сайте, `""` до публикации), `targetType`, `siteChanged` (bool — на сайте текст правили после публикации), `siteCheckedAt`.
- `POST /api/seo/articles/:id/approve` — тело `{ when: "slot"|"now", force?: bool }`. Если при публикации обнаружено, что запись правили на сайте, статья уходит в `failed` (`failedPhase: "publish"`, `siteChanged: true`, `errorCode: "site_changed"`) и **не** перезаписывается; повтор с `force: true` перезаписывает.
- `POST /api/seo/articles/:id/republish` — опубликованную статью отправить на сайт заново (обновить ту же запись, без дубля). Тело `{ force?: bool }`. 202 + статья (`status: "publishing"`).
- `POST /api/seo/articles/:id/check-site` — сверить checksum с сайтом. Ответ: статья с актуальным `siteChanged`, `siteCheckedAt`.
- `PUT /api/seo/articles/:id` теперь разрешён и для `published` (правка перед `republish`).
- `POST .../check-site` дополнительно отдаёт `siteExists` (false — запись на сайте удалена; при повторной публикации создастся заново). 409 — статья не публиковалась на сайт или цель сайта сменилась.
- `publishMode` статьи и `mode` в `GET .../publish-target`: `ssh` | `http` (REST плагина / HTTP-хук) | `dry-run`; `publish-target` также отдаёт `targetType`.
- `site.cms` теперь вычисляется из цели: `wordpress` | `modx` | `static` | `hook`. **Новый сайт создаётся без цели** (`target.type: ""`, `configured: false`, публикации тестовые). `PUT .../site { cms }` у сайта без цели только запоминает CMS (подсказка), у настроенного — смена CMS ставит стандартную цель этой CMS (старое поведение).
- `POST .../target/check`: `status` может быть `warning` (связь есть, но цель, похоже, неверная — например, «статический каталог» на сайте с wp-config.php/MODX); текст — в `warning` (и в `target.error`).
- Подпись REST плагина и HTTP-хука: заголовки `X-AMP-Timestamp`, `X-AMP-Nonce`, `X-AMP-Signature` = HMAC-SHA256 от `<ts>.<nonce>.<МЕТОД> <маршрут>\n<тело>` (маршрут хука — `hook`); повтор nonce в окне отклоняется (см. HOOK_CONTRACT.md).
- Документы в кабинете (admin): `GET /api/seo/wp-plugin/rules` и `GET /api/seo/hook/contract` — HTML (таблицы, заголовки); `GET /api/seo/hook/amp-receiver.php` — файл примера приёмника.
- Хук может вернуть `url` путём от корня (`/blog/slug/`) — сервис дополнит доменом сайта.
- «ИИ и ключи»: свой адрес API — только https, публичный домен, порт 443; `check` с ключом короче 8 символов — 400. Ключ из кабинета включает и генератор пакетов без перезапуска: `GET /api/state` → `mode: "ai"`, `provider: "zai"`, `model` = модель текстов.
- `detect-target`: если корень сайта не указан, ищется в типовых местах (`~/public_html`, `~/www`, `/var/www/<домен>`…) — найденный придёт в `webRoot` с `webRootDetected: true`; интерфейсу стоит предложить сохранить его через `PUT .../site { webRoot }`.

### 5.3 ИИ и ключи (`/api/settings/ai`, admin)
`GET /api/settings/ai` →
```json
{ "provider": "zai",
  "apiKey": { "saved": true, "mask": "••••1234", "source": "db|env|none" },
  "baseUrl": "https://api.z.ai/api/paas/v4", "baseUrlPreset": "general|coding|custom",
  "presets": { "general": "https://api.z.ai/api/paas/v4", "coding": "https://api.z.ai/api/coding/paas/v4" },
  "textModel": "glm-5.3", "reasoningEffort": "low|high|max", "maxTokens": 16384,
  "images": { "enabled": true, "model": "glm-image", "monthlyLimit": 30 },
  "generator": "zai|demo", "demo": false, "updatedAt": "…|null", "checkedAt": "…|null", "checkStatus": "ok|error|unchecked" }
```
Ключ наружу не отдаётся никогда — только `mask` (последние 4 символа). `source: "env"` — ключ из переменной окружения (БД пуста).
`PUT /api/settings/ai` — тело (любое подмножество): `{ apiKey?: string|null, baseUrl?, baseUrlPreset?, textModel?, reasoningEffort?, maxTokens? (1024–131072), images?: { enabled?, model?, monthlyLimit? (0–1000) } }`. `apiKey: null` — удалить сохранённый ключ, пустая строка/нет поля — оставить. Ответ: как `GET`. 400 — текст ошибки.
`POST /api/settings/ai/check` — тело `{ apiKey? }` (проверить ещё не сохранённый ключ) или пустое. Ответ 200: `{ "ok": true, "model": "glm-5.3", "latencyMs": 840, "note": "Ключ работает." }` или `{ "ok": false, "error": "Z.AI отклонил ключ (HTTP 401)." }`.

### 5.4 Расход ИИ и Топвизор без проверок
- Каждый ответ Z.AI (тексты статей, пакеты постов, картинки) пишется в `ai_usage(ts, project_id, article_id, kind text|image|package, model, tokens_in, tokens_out, images)`.
- Статья (`GET /api/seo/articles/:id`): `tokens: { text: { tokensIn, tokensOut, requests }, images, totalTokens }`, `balance` (как ниже или `null`).
- `GET/PUT /api/settings/ai`: `tokenPackage` (токенов), `periodStart` (ГГГГ-ММ-ДД), `balance: { estimated: true, tokenPackage, periodStart, spentTokens, images, remaining, note } | null`. Остаток расчётный (для оплаты по токенам у Z.AI нет API баланса); тариф подписки — `GET /api/settings/ai/quota` (§5.6).
- `GET /api/settings/ai/usage?from&to&projectId[&format=csv]` → `{ from, to, days: [{ date, projectId, projectName, tokensIn, tokensOut, images, requests }], byProject, byKind, totals, projects, balance }` (даты по UTC, по умолчанию 30 дней).
- Топвизор: без проверок позиций источник `empty` (`summary.sources.topvisor`), при сбое — `error`; оба не блокируют публикацию, в `summary.notes` — предупреждение.

### 5.5 Публикация в WordPress: картинки, адрес, проверка
- Цели `wp-posts` / `wp-cpt-existing` / `wp-plugin`: `settings.featured` = `cover` (по умолчанию) | `hero` | `none`, `settings.heroInContent` = `no` (по умолчанию) | `yes`.
- `published_url` — из WordPress (`wp post list --post__in=ID --field=url` / ответ плагина).
- Статья: `siteHttp` (код HTTP-проверки адреса с сервера кабинета, `0` — не ответил, `null` — не проверялось), `siteFound` (true | false | null). `check-site` повторяет HTTP-проверку.
- `errorCode: "slug_taken"` — на сайте запись с таким адресом без `amp_id`; `POST .../approve { when, newSlug: true }` — опубликовать с адресом `slug-2` (следующим свободным).
- `target/check` для WP: `warning`, если `home` WordPress не совпадает с доменом проекта.

### 5.6 Раунд 3: картинки, удаление, закрытые кластеры, баланс, отзывы
- **Без картинок на сайт не уходит.** Для живой публикации (SSH/HTTP, не тестовой) нужны обложка и главный экран JPEG/PNG (SVG-заглушка не считается). `approve`/`republish`/`push-images` → `409 { code: "no_images" }`; запланированная публикация → `failed`, `errorCode: "no_images"`. Статья: `imagesProblem` (текст или `""`). Планировщик в режиме «авто» пропускает такие статьи; `scheduler.waitingImages` — сколько ждут. Для тестов: `SEO_ALLOW_NO_IMAGES=1`.
- **Своя картинка:** `POST /api/seo/articles/:id/images/cover|hero`, тело — файл `image/jpeg|png` (до 10 МБ, от 600×300), `generator: "upload"`. У опубликованной статьи ставит `imagesPending: true`.
- **Картинки опубликованной статьи:** `POST .../regenerate { target: "images", imageEdits?, prompts?, palette? }` разрешён для `published` (текст — только ручной правкой). Во время генерации `status: generating`, `imageRegen: true`; по окончании статья снова `published`, `imagesPending: true`. `POST .../push-images` (202) — на сайт только картинки (`imagesPushing` пока идёт): WP-CLI — изображение записи и `<p class="amp-hero">` в начале текста; плагин 1.1 — `POST …/articles/<ampId>/images` / `wp amp-content images`; MODX — новые файлы (имя с хешем), TV обложки, картинка в начале текста; static и хук — полная публикация с проверкой правок на сайте. Правки редактора в тексте не перезаписываются.
- **Удаление:** `DELETE /api/seo/articles/:id { fromSite: true|false }` → `{ ok, site: "removed" | "missing" | "kept" | "none" }`. На сайте: WordPress — в корзину (только запись с нашим `amp_id`), плагин 1.1 — `DELETE …/articles/<ampId>` / `wp amp-content delete`, MODX — ресурс в корзину, static — папка статьи (только с нашим `<meta name="amp-id">`), строка sitemap и список раздела, хук — действие `delete`. Тема статьи снова `need_article`.
- **Закрытые кластеры:** `GET /api/seo/projects/:id/covered` → `[{ clusterId, name, queries, demand, position, topQueries, articleId, title, url, publishedAt, live }]`. Во вкладке «Кластеры и спрос» закрытые (`published`) не показываются — они в блоке «Закрыто статьями».
- **Баланс и тарифы:** `GET /api/settings/ai/quota[?refresh=1]` → `{ available, plan, level, windows: [{ kind: session|week|mcp, label, percent, resetAt, used, limit, remaining }] , note?, checkedAt, balance }` — метод мониторинга подписки Z.AI `/api/monitor/usage/quota/limit` (ключ без `Bearer`; в справочнике API не описан, отвечает для ключей Coding Plan; кеш 5 мин). `GET /api/seo/projects/:id/balances` → `{ zai, zaiEstimate, topvisor: { balance, tariff, operations?, source: info|history, note? } | { error }, topvisorConnected }` — Топвизор: `get/bank_2/info`, если пусто — сумма `get/bank_2/history` (бесплатное чтение; проверки позиций не запускаются).
- **Внешние ссылки:** `summary.backlinks = { total, sampled, domains: [{ domain, links, lastSeen, example, target }], history: [{ date, value }] } | null` — Вебмастер `links/external/samples` (до 500) и `links/external/history`.
- **Список статей static:** при публикации/удалении в каталоге раздела — `amp-articles.json`; `index.html` раздела обновляется между `<!--amp:list-->…<!--/amp:list-->`, если файла нет — создаётся страница со списком.
- **Превью в дизайне сайта:** `GET /api/seo/articles/:id/site-preview` — настоящая страница статьи сайта (опубликованная статья проекта или статья из обхода), блок `<article>/<main>` заменён нашим текстом, скрипты вырезаны, `<base href>` — сайт, CSP `sandbox`.
- **MODX 3:** скрипты публикации и поиска разделов работают и с MODX 2 (`core/model/modx`), и с MODX 3 (`core/src/Revolution`, классы `MODX\Revolution\…`).
- **Отзывы о сервисе («Идея или ошибка»):** таблица `seo_feedback`; `GET/POST /api/seo/feedback { kind: idea|bug, text, projectId?, view? }`, `PUT /api/seo/feedback/:id { status: new|planned|done|rejected, note? }`, `DELETE`. Плавающая кнопка на всех экранах, вкладка «Улучшения сервиса».

### 5.7 Раунд 4: сверка с сайтом, одна картинка, промпты картинок, баланс Z.AI
- **Сверка «Опубликовано» с сайтом:** `POST /api/seo/projects/:id/sync` (202) запускает проверку, `GET …/sync` → `{ running, startedAt, finishedAt, total, checked, missing, offline, unchecked, error }`. Живые публикации проверяются адаптером цели за одно подключение (`status`) и HTTP-адресом (404/410 — «нет на сайте»); тестовые публикации — сразу «нет на сайте». Статья: `siteMissing`. В «Опубликовано» такие статьи сверху, красным, с действиями «Опубликовать» (`republish`: старый `remoteId` сбрасывается, запись создаётся заново), «Редактировать», «Картинки», «Удалить из сервиса» (`DELETE { fromSite: false }`, тема → `need_article`).
- **Одна картинка:** `POST …/regenerate { target: "images", roles: ["cover"] | ["hero"] }` — вторая картинка не меняется (если её нет — делаются обе). Кнопки «Перегенерировать обложку / главный экран» в очереди и в окне «Картинки», выбор в форме.
- **Промпт картинок:** русский бриф (его видно и можно править) переводится текстовой моделью в английскую конкретную сцену (`visualPrompt`, reasoning low); в конец всегда добавляется запрет любого текста, иероглифов, логотипов и артефактов (`noTextRule`). Заголовок в бриф идёт без кавычек. Сбой перевода — уходит русский бриф с тем же запретом. Файл — JPEG 92, 4:4:4, до 1920 px по длинной стороне (раньше 1280, качество 90).
- **Баланс Z.AI по API:** `GET /api/settings/ai/quota` → дополнительно `account: { balance, total, recharge, gift, spent, frozen, currency }` из `/api/biz/account/query-customer-account-report` (Bearer-ключ; метод не описан в справочнике Z.AI, им пользуются официальный клиент и утилиты сообщества). `balance` — доступно (availableBalance).
- **Окна:** корень окна — `<form>` или `.dialog-wrap`; тело `.dialog-body` прокручивается, окно не выше экрана.
