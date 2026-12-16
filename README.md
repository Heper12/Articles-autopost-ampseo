# Амплитуда · Контент — локальная копия

Копия из `amp-content-backup` для разработки. Оригинал не тронут.

## Запуск
- Windows: установить Node.js 22.13+ (https://nodejs.org), дважды кликнуть `start.bat` (при первом запуске сам выполнит `npm install`).
  Ключи — в `start-local.bat` (образец `start-local.example.bat`). Для пробы без доступов: `set SEO_DEMO=1`.
- Linux/macOS: `./start.sh`.
- Кабинет: http://127.0.0.1:4310/ (без пароля — пароль включается только с IRINOCHI_PUBLIC_ORIGIN).

База — `data/content.sqlite` (копия рабочей). По умолчанию ИИ выключен (`IRINOCHI_AI_PROVIDER=none`).
Для генерации: `IRINOCHI_AI_PROVIDER=zai`, `ZAI_API_KEY=...`, при необходимости `ZAI_MODEL=glm-5.3`.

## Переменные окружения
| Переменная | Назначение |
|---|---|
| IRINOCHI_PORT | порт, по умолчанию 4310 |
| IRINOCHI_DATA_DIR | папка с content.sqlite |
| IRINOCHI_AI_PROVIDER | zai / groq / openai / ollama / none |
| ZAI_API_KEY, ZAI_MODEL | ключ и модель Z.AI (по умолчанию glm-4.5-flash) |
| IRINOCHI_IMAGE_PROVIDER, IRINOCHI_IMAGE_MONTHLY_LIMIT | генерация картинок |
| IRINOCHI_SOCIAL_KEY | ключ шифрования доступов к соцсетям |
| IRINOCHI_PUBLIC_ORIGIN, IRINOCHI_LOGIN, IRINOCHI_PASSWORD | публичный HTTPS-режим |

### Модуль «Статьи для сайта» (SEO)
| Переменная | Назначение |
|---|---|
| ZAI_API_KEY | ключ Z.AI для текстов и картинок статей; без него — демо-генератор. Не зависит от IRINOCHI_AI_PROVIDER |
| SEO_TEXT_MODEL | модель текстов статей, по умолчанию `glm-5.3` (ZAI_MODEL на модуль не влияет) |
| ZAI_BASE_URL | адрес API Z.AI, по умолчанию `https://api.z.ai/api/paas/v4`; для подписки GLM Coding Plan — `https://api.z.ai/api/coding/paas/v4` |
| SEO_REASONING_EFFORT | глубина рассуждения GLM-5.x: `low` (по умолчанию), `high`, `max` |
| SEO_MAX_TOKENS | лимит ответа модели, по умолчанию 16384 (1024–131072) |
| SEO_IMAGE_PROVIDER | `none` — всегда SVG-обложки, без платных картинок. Картинки Z.AI (glm-image: обложка 1568×1056, главный экран 1728×960) списываются из месячного лимита кабинета IRINOCHI_IMAGE_MONTHLY_LIMIT |
| SEO_DEMO | `1` — все источники и генератор в демо-режиме (без сети) |
| SEO_PUBLISH_DRY_RUN | `1` — только тестовая публикация в `data/published/` |
| SEO_ALLOW_DEMO_PUBLISH | `1` — разрешить выкладку по SSH статей демо-генератора и статей по анализу на демо-данных (только для тестов) |
| SEO_SCHEDULER | `0` — не запускать планировщик статей |

Планировщик работает только для сайтов с включённым «Автопостингом» (`site.enabled`, по умолчанию выключен).
Бэкапы файлов, которые правятся по SSH, и временные файлы публикации лежат вне корня сайта: `~/.amp-content/backups/`, `~/.amp-content/tmp/`.

## Модуль «Статьи для сайта»
Меню «Сайт»: Обзор сайта → На утверждении → Опубликовано → Доступы и настройки.
Спецификация — `docs/SEO_SPEC.md`, отчёты ревью — `docs/reviews/`, скриншоты — `docs/screens/`. Тесты: `npm test`.
Перед включением полного автопостинга: проверить доступы живьём (Метрика, GSC, Вебмастер, Топвизор — только чтение) и провести 2–3 статьи через утверждение.
