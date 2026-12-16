#!/usr/bin/env bash
# Локальный запуск копии «Амплитуда · Контент»
cd "$(dirname "$0")"
export IRINOCHI_DATA_DIR="$PWD/data"
export IRINOCHI_PORT="${IRINOCHI_PORT:-4310}"
export IRINOCHI_AI_PROVIDER="${IRINOCHI_AI_PROVIDER:-none}"   # zai + ZAI_API_KEY для генерации
exec node app/server.mjs
