#!/usr/bin/env bash
# Обновление «Амплитуда · Контент» на VDS: бэкап данных, git pull, зависимости (если менялся lock), сборка WP-плагина, запуск.
# Трогает только свой сервис. Переменные: AMP_SERVICE (amp-content), AMP_DATA_DIR (/var/lib/amp-content), AMP_BACKUP_DIR (/root).
set -euo pipefail

SERVICE="${AMP_SERVICE:-amp-content}"
DATA_DIR="${AMP_DATA_DIR:-/var/lib/amp-content}"
BACKUP_DIR="${AMP_BACKUP_DIR:-/root}"

cd "$(dirname "$(readlink -f "$0")")/.."
[ -d ./.node/bin ] && export PATH="$PWD/.node/bin:$PATH"

stamp="$(date +%Y%m%d-%H%M%S)"
echo "→ Останавливаю $SERVICE"
systemctl stop "$SERVICE"
# Сервис запускается снова при любом выходе (в том числе по ошибке), чтобы сайт не остался лежать.
trap 'echo "→ Запускаю $SERVICE"; systemctl start "$SERVICE" || true; systemctl --no-pager --lines=5 status "$SERVICE" || true' EXIT

if [ -d "$DATA_DIR" ]; then
  backup="$BACKUP_DIR/amp-db-$stamp.tar.gz"
  echo "→ Бэкап $DATA_DIR → $backup"
  tar -czf "$backup" -C "$(dirname "$DATA_DIR")" "$(basename "$DATA_DIR")"
  chmod 600 "$backup"
else
  echo "→ Папки данных $DATA_DIR нет — бэкап пропущен"
fi

before="$(git rev-parse HEAD)"
echo "→ git pull --ff-only"
git pull --ff-only
after="$(git rev-parse HEAD)"

if [ ! -d node_modules ] || ! git diff --quiet "$before" "$after" -- package-lock.json; then
  echo "→ package-lock.json изменился — npm ci --omit=dev"
  npm ci --omit=dev
else
  echo "→ Зависимости не менялись — npm ci не нужен"
fi

echo "→ Сборка amp-content.zip"
node scripts/build-wp-plugin.mjs

chmod -R a+rX .
echo "→ Готово: $before → $after"
