# Модуль «Статьи для сайта» (SEO-автопостинг) — спецификация

Расширение существующего кабинета «Амплитуда · Контент» (Node 22, `node:sqlite`, vanilla JS SPA).
Дизайн-референс: `docs/design/` (Main = обзор, Review = утверждение, NewProject = доступы).
Стиль — существующие токены `app/public/app.css` (`--night #241a35`, `--purple #5c38b0`, `--paper #f6f5fa`, `--line #e7e2ee`, …).

## Цель (ТЗ заказчика)
Администратор добавляет проекты доменами, подключает Яндекс Метрику, Google Search Console, Яндекс Вебмастер,
Топвизор и SSH-доступ к сайту. Сервис:
1. анализирует сайт: структура, контент страниц, внутренние ссылки (перелинковка), запросы и кластеры, посаженные на страницы, текущие позиции;
2. анализирует актуальный спрос и находит кластеры без посадочной страницы / со слабой позицией;
3. генерирует статьи (Z.AI, GLM) в раздел статей сайта + обложку и картинку главного экрана статьи;
4. перед выкладкой показывает в панели: как статья будет выглядеть на сайте, какие кластеры/ключи и ссылки заложены, мета;
5. уточнения: для одной статьи или для всех статей очереди; цель — текст / картинки / оба; статья перегенерируется с учётом уточнения;
6. после утверждения сервис сам публикует статью на сайт по SSH;
7. SSH-доступ также для администрирования: проверка, просмотр/правка файлов, выполнение команды;
8. режим «полностью автоматически»: без утверждения, генерация и публикация по расписанию.

## Жёсткие правила
- **Топвизор: только чтение уже собранных позиций.** Никаких запросов, запускающих платную проверку позиций
  (`edit/positions_2/checker/go` и аналоги). Если свежих позиций нет — показать «Проверку позиций запускаете вы в Топвизоре».
- **Метрика: только чтение** (stat API). Никаких изменений счётчиков/целей.
- Секреты (токены, SSH-ключи, пароли) хранятся зашифрованными (AES-256-GCM; ключ `IRINOCHI_SOCIAL_KEY`, иначе
  локальный ключ в `data/seo.key`, создаётся автоматически). В API наружу секреты не отдаются никогда (только `hasSecret: true`).
- Внешние сети могут быть недоступны. Каждый источник работает в двух режимах: **реальный** (есть доступы, запрос прошёл)
  и **демо** (`SEO_DEMO=1` или нет доступов/сеть недоступна). Демо-данные детерминированы по домену и **всегда помечены**
  в API (`source: "demo"`) и в интерфейсе (плашка «Демо-данные»). Никогда не выдавать демо за реальные.
- Генерация: если нет `ZAI_API_KEY` — демо-генератор шаблонных статей с пометкой `generator: "demo"`.
- Публикация: если SSH не настроен или `SEO_PUBLISH_DRY_RUN=1` — «тестовая публикация» в `data/published/<projectId>/<slug>/`
  с пометкой `publishMode: "dry-run"`.
- Весь сгенерированный HTML статьи санитизируется по allowlist (p, h2, h3, ul, ol, li, strong, em, a[href], blockquote, table, thead, tbody, tr, th, td, img[src,alt] только для своих изображений). Ссылки — только http(s) и относительные.
- Только для роли admin. Клиентский портал модуль не видит.
- Сообщения пользователю — по-русски, коротко и понятно.

## Файлы и владельцы
- Бэкенд (программист): `app/seo/*.mjs`, правка `app/server.mjs` (подключение `seoApi`, планировщика, ассетов `/seo.js`, `/seo.css`), `package.json`, `tests/*.test.mjs`.
- Фронтенд (дизайнер): `app/public/seo.js`, `app/public/seo.css`, минимальные правки `app/public/app.js` и `app/public/index.html` (пункты навигации, регистрация страниц).
- Остальные файлы не трогать без необходимости.

## Модель данных (SQLite, таблицы `seo_*`, создаются в `app/seo/db.mjs`)
- `seo_sites(project_id PK→projects ON DELETE CASCADE, domain, articles_path DEFAULT '/blog/', cms DEFAULT 'static' /* static|modx|wordpress */, web_root, mode DEFAULT 'review' /* review|auto */, per_week DEFAULT 3, publish_days DEFAULT '[1,3,5]' /* ISO 1..7 */, publish_time DEFAULT '10:00', author DEFAULT '', created_at, updated_at)`
- `seo_connections(project_id, kind /* metrika|gsc|webmaster|topvisor|wordstat|ssh */, settings JSON /* без секретов */, secret BLOB, status /* connected|error|unchecked */, error, checked_at, PK(project_id,kind))`
- `seo_analyses(id, project_id, status /* running|ready|failed */, source /* real|demo|mixed */, summary JSON, error, started_at, finished_at)`
- `seo_pages(analysis_id, url, title, h1, words, depth, inlinks, outlinks, kind /* home|service|article|category|other */)`
- `seo_links(analysis_id, from_url, to_url, anchor)`
- `seo_clusters(id, analysis_id, project_id, name, queries JSON [{q,freq,position,url}], demand, landing_url, position, status /* need_article|strengthen|covered|planned|in_review|published */)`
- `seo_articles(id, project_id, cluster_id, status /* generating|review|approved|publishing|published|failed|rejected */, title, slug, meta_title, meta_description, lead, html, keywords JSON, links JSON [{anchor,url}], generator, revision, history JSON, scheduled_at, published_at, published_url, publish_mode, error, created_at, updated_at)`
- `seo_images(id, article_id, role /* cover|hero */, type, bytes, prompt, generator, created_at)`
- `seo_refinements(id, project_id, article_id NULL /* NULL = все в очереди */, target /* text|images|both */, note, created_at)`

## API (admin). Ответы JSON; ошибки `{error}` с кодом 4xx.
- `GET  /api/seo/projects/:pid` → `{site, connections:[{kind,status,settings,hasSecret,checkedAt,error}], analysis:{id,status,source,summary,finishedAt}|null, counts:{review,approved,published,generating}, generator:"zai"|"demo", demo:boolean}`
- `PUT  /api/seo/projects/:pid/site` ← `{domain, articlesPath, cms, webRoot, mode, perWeek, publishDays, publishTime}` → site
- `PUT  /api/seo/projects/:pid/connections/:kind` ← `{settings:{…}, secret?:string}` → connection (без секрета)
  - metrika: settings `{counterId}`, secret OAuth-токен
  - gsc: settings `{siteUrl}`, secret OAuth access/refresh-токен или JSON сервис-аккаунта
  - webmaster: settings `{userId?, hostId}`, secret OAuth-токен
  - topvisor: settings `{userId, projectId}`, secret API-ключ
  - wordstat: settings `{}`, secret OAuth-токен (опционально, для спроса)
  - ssh: settings `{host, port, username, authType:'key'|'password'}`, secret приватный ключ или пароль
- `POST /api/seo/projects/:pid/connections/:kind/check` → connection со статусом
- `DELETE /api/seo/projects/:pid/connections/:kind`
- `POST /api/seo/projects/:pid/analysis` → `{id,status}` (асинхронно; 409 если уже идёт)
- `GET  /api/seo/projects/:pid/analysis` → последний анализ с `summary {pages, indexed, queries, clusters, needArticle, top10, traffic30d, avgPosition, sources:{crawl, metrika, gsc, webmaster, topvisor, wordstat: "real"|"demo"|"off"}}`
- `GET  /api/seo/projects/:pid/clusters?status=` → `[cluster]`
- `GET  /api/seo/projects/:pid/pages` → `[page]` (до 500); `GET …/links?url=` → `[link]`
- `POST /api/seo/projects/:pid/plan` ← `{count?:1..10, clusterIds?:[]}` → `[article]` (статус generating, генерация в фоне)
- `GET  /api/seo/projects/:pid/articles?status=` → `[article без html]`
- `GET  /api/seo/articles/:id` → article полностью + `images:[{id,role,generator}]`, `cluster`
- `PUT  /api/seo/articles/:id` ← `{title, metaTitle, metaDescription, html, scheduledAt}` (ручная правка; html санитизируется)
- `POST /api/seo/articles/:id/regenerate` ← `{target:'text'|'images'|'both', note}` → article (generating)
- `POST /api/seo/projects/:pid/refine` ← `{target, note}` → `{count}` — уточнение для всех статей со статусом review
- `POST /api/seo/articles/:id/approve` ← `{when:'slot'|'now'}` → article (approved / publishing)
- `POST /api/seo/articles/:id/reject` → article (rejected; кластер возвращается в need_article)
- `GET  /api/seo/images/:id` → байты изображения (image/jpeg|png|svg+xml с CSP sandbox для svg)
- `POST /api/seo/projects/:pid/ssh/exec` ← `{command}` → `{code, stdout, stderr}` (таймаут 20 с, вывод до 64 КБ)
- `GET  /api/seo/projects/:pid/ssh/files?path=` → `{path, entries:[{name,type,size}]}` или `{path, content}` для файла (до 512 КБ)
- `PUT  /api/seo/projects/:pid/ssh/files` ← `{path, content}` → `{ok, backup}` (бэкап `file.amp-bak-<ts>` перед записью; путь только внутри web_root)

## Публикация (CMS-адаптеры, `app/seo/publish.mjs`)
- `static`: загрузить `<web_root><articles_path><slug>/index.html` (шаблон страницы статьи с мета, обложкой и hero), изображения рядом; дописать URL в `<web_root>/sitemap.xml`, если файл есть.
- `modx`: загрузить во временный каталог PHP-скрипт, который через MODX API создаёт ресурс в родителе (настройка `parentId`) и кладёт изображения в `assets/images/blog/`; выполнить `php`, удалить скрипт.
- `wordpress`: `wp post create` (WP-CLI) + `wp media import`.
- SSH через npm-пакет `ssh2`. Ошибки — понятным текстом в `article.error`, статус `failed`, повтор доступен.

## Планировщик (`app/seo/scheduler.mjs`)
Каждые 60 с: для сайтов с mode=`review` поддерживать в очереди на утверждение статьи на ближайшие слоты (не больше per_week);
approved-статьи публиковать в свой слот (или сразу при `when:'now'`). Для mode=`auto`: генерировать, автоматически утверждать и публиковать в слоты.
Слоты считаются в часовом поясе проекта (`projects.time_zone`).

## Интерфейс (seo.js)
Пункты навигации (над существующими, отдельной группой «Сайт»): «Обзор сайта», «На утверждении» (счётчик), «Опубликовано», «Доступы и настройки».
- Обзор: показатели, таблица кластеров с вкладками (Кластеры и спрос / Позиции / Структура / Перелинковка), блок режима публикации, состояние источников, кнопки «Запустить анализ», «Подобрать темы».
- На утверждении: очередь слева, превью «как на сайте» (адрес, обложка, hero, текст), справа «Что заложено» (кластер, ключи, ссылки с анкорами, мета), блок уточнения (эта статья / все; текст / картинки / оба), «Перегенерировать», «Утвердить», «Отклонить», ручная правка.
- Опубликовано: список с адресами, датой, режимом (реально / тест).
- Доступы и настройки: домен, раздел статей, CMS, корень сайта, режим и расписание; карточки подключений с формами и проверкой; SSH-инструменты (файлы, команда).
- Состояния: загрузка, пусто, ошибка, демо-плашка; доступность (кнопки, label, фокус, контраст), адаптив до 390 px.
