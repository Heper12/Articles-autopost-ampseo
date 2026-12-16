# Деплой «Амплитуда · Контент» v3 на VDS рядом с другими проектами

Главное правило: **меняем только свою папку, свой сервис и свой файл конфига nginx.** Системный Node, общий nginx, соседние папки, pm2 других проектов, сертификаты чужих доменов — не трогаем.

Обозначения ниже (подставьте свои):
- `/var/www/projects` — общая папка, где лежат 4 проекта;
- `amp-content` — папка нашего сервиса (старая версия);
- `content.ampseo.ru` — домен кабинета.

---

## Шаг 0. Разведка — только чтение, ничего не меняет

```bash
cd /var/www/projects && ls -la              # какие папки есть, чьи они (владелец)
ss -ltnp                                     # какие порты заняты и какими процессами
systemctl list-units --type=service | grep -iE 'amp|irinochi|node'
pm2 list 2>/dev/null                         # если используется pm2
sudo nginx -T 2>/dev/null | grep -nE 'server_name|proxy_pass|root '   # кто на каком домене/порту
node -v                                      # системный Node (НЕ обновлять!)
ls -la amp-content && cat amp-content/*.service 2>/dev/null
```

Запишите: **как сейчас запущен наш сервис** (systemd-юнит / pm2-процесс / Passenger), **на каком порту** он слушает, **в каком файле nginx** его домен, **под каким пользователем** работает. Дальше действуем ровно этим же способом и только с этими объектами.

## Шаг 1. Резервная копия — только своей папки

```bash
cd /var/www/projects
sudo tar -czf ~/amp-content-backup-$(date +%F-%H%M).tar.gz amp-content
```

В бэкапе главное — **рабочая база** `content.sqlite` (и `seo.key`, если есть). На сервере она новее, чем любая локальная копия: её нельзя заменять файлом из архива.

## Шаг 2. Новая версия — в новую папку рядом

На своём компьютере (PowerShell), из папки, куда распакован `amp-content-v3.1-with-git.zip`:

```powershell
scp -r app integrations package.json package-lock.json user@SERVER:/var/www/projects/amp-content-v3/
```

`node_modules`, `data`, `.git` и `content.sqlite` из архива **не копируем**.

На сервере:

```bash
cd /var/www/projects
sudo chown -R <пользователь_сервиса>: amp-content-v3     # тот же пользователь, что у старой папки
mkdir -p amp-content-v3/data
cp -a amp-content/data/. amp-content-v3/data/ 2>/dev/null || cp -a amp-content/content.sqlite amp-content-v3/data/
```

Если в старой версии база лежала не в `data/`, а в корне (`amp-content/content.sqlite`) — копируем её в `amp-content-v3/data/content.sqlite`.

## Шаг 3. Node — свой, внутри папки проекта

Нужен Node **22.13 или новее**. Если `node -v` из шага 0 старше — **не обновляйте системный Node** (соседние проекты могут сломаться). Поставьте свой в папку проекта:

```bash
cd /var/www/projects/amp-content-v3
curl -fsSLO https://nodejs.org/dist/v22.13.1/node-v22.13.1-linux-x64.tar.xz
tar -xf node-v22.13.1-linux-x64.tar.xz && mv node-v22.13.1-linux-x64 .node && rm node-v22.13.1-linux-x64.tar.xz
./.node/bin/node -v
```

(В старом бэкапе рядом лежал файл `node` — это и был такой «свой» Node. Можно использовать его, если `./node -v` ≥ 22.13.)

Зависимости — только локально, без `-g`:

```bash
PATH=$PWD/.node/bin:$PATH npm ci --omit=dev
```

## Шаг 4. Настройки — файл `.env` только для нашего сервиса

```bash
cd /var/www/projects/amp-content-v3
cat > .env <<'EOF'
IRINOCHI_PORT=4310
IRINOCHI_DATA_DIR=/var/www/projects/amp-content-v3/data
IRINOCHI_PUBLIC_ORIGIN=https://content.ampseo.ru
IRINOCHI_LOGIN=admin
IRINOCHI_PASSWORD=придумайте-длинный-пароль
IRINOCHI_SOCIAL_KEY=тот-же-что-был-в-старой-версии-если-был
EOF
chmod 600 .env
```

- `IRINOCHI_PORT` — тот же порт, что у старой версии (из шага 0), чтобы nginx не трогать. Если хотите прогнать тест параллельно — временно возьмите свободный порт (проверьте `ss -ltnp | grep 4311`).
- **Не ставьте** `SEO_DEMO=1` и `SEO_ALLOW_DEMO_PUBLISH=1` на боевом сервере.
- Ключ Z.AI в `.env` не нужен — он вводится в кабинете, раздел «ИИ и ключи».
- `IRINOCHI_SOCIAL_KEY` (если был) переносится без изменений, иначе сохранённые доступы не расшифруются.

## Шаг 5. Пробный запуск на другом порту (старая версия продолжает работать)

```bash
cd /var/www/projects/amp-content-v3
set -a; . ./.env; set +a
IRINOCHI_PORT=4311 IRINOCHI_PUBLIC_ORIGIN= ./.node/bin/node app/server.mjs
```

В другом окне SSH: `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4311/` → `200`. Остановите пробный запуск `Ctrl+C`.

Если ваш компьютер может открыть туннель: `ssh -L 4311:127.0.0.1:4311 user@SERVER` и откройте http://127.0.0.1:4311 — увидите новый кабинет с вашими данными.

## Шаг 6. Переключение — только наш сервис

### Если был systemd

Найдите **свой** юнит (из шага 0), например `/etc/systemd/system/amp-content.service`, сделайте копию и поменяйте в нём только пути:

```bash
sudo cp /etc/systemd/system/amp-content.service ~/amp-content.service.bak
sudo nano /etc/systemd/system/amp-content.service
```

```ini
[Service]
User=<пользователь_сервиса>
WorkingDirectory=/var/www/projects/amp-content-v3
EnvironmentFile=/var/www/projects/amp-content-v3/.env
ExecStart=/var/www/projects/amp-content-v3/.node/bin/node app/server.mjs
Restart=on-failure
```

```bash
sudo systemctl daemon-reload
sudo systemctl restart amp-content          # ТОЛЬКО наш юнит
sudo systemctl status amp-content --no-pager
journalctl -u amp-content -n 30 --no-pager  # ищем строку «Амплитуда · Контент v3»
```

### Если был pm2

```bash
pm2 describe <имя_нашего_процесса>          # убедиться, что это он
pm2 delete <имя_нашего_процесса>            # ТОЛЬКО он, никаких pm2 kill / restart all
cd /var/www/projects/amp-content-v3
pm2 start ./.node/bin/node --name <то_же_имя> -- --env-file=.env app/server.mjs
pm2 save
```

### Если был Passenger (как на shared-хостинге)

Поменяйте корень приложения своего домена на новую папку в панели или в его конфиге; добавьте в `.env` `IRINOCHI_PASSENGER=1`. Другие домены не трогайте.

## Шаг 7. nginx — только если поменялся порт или домен

Чаще всего порт тот же — **nginx трогать не нужно.** Если всё же нужно:

```bash
sudo cp /etc/nginx/sites-available/content.ampseo.ru ~/nginx-content.bak   # только свой файл
sudo nano /etc/nginx/sites-available/content.ampseo.ru                   # поменять proxy_pass на нужный порт
sudo nginx -t                    # ОБЯЗАТЕЛЬНО: проверка всех конфигов
sudo systemctl reload nginx      # reload, не restart — соседние сайты не отключатся
```

Минимальный блок для нового домена (если раньше его не было):

```nginx
server {
    server_name content.ampseo.ru;
    client_max_body_size 25m;
    location / {
        proxy_pass http://127.0.0.1:4310;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 120s;
    }
}
```

Сертификат — **только для своего домена**: `sudo certbot --nginx -d content.ampseo.ru` (не запускать certbot без `-d`).

## Шаг 8. Проверка

1. https://content.ampseo.ru открывается, просит логин и пароль из `.env`.
2. В меню есть раздел «Сайт», старые пакеты и клиенты на месте.
3. «ИИ и ключи» → ввести ключ Z.AI → «Проверить».
4. Соседние проекты: `curl -I https://<домен_соседа>` для каждого — `200`/`301` как раньше; `ss -ltnp` — их порты на месте.

## Откат (за минуту)

```bash
sudo cp ~/amp-content.service.bak /etc/systemd/system/amp-content.service   # или pm2: вернуть старый процесс
sudo systemctl daemon-reload && sudo systemctl restart amp-content
```

Старая папка `amp-content` не удалялась — она сразу заработает. Новую папку `amp-content-v3` можно оставить для разбора. Удалять старую — не раньше чем через неделю стабильной работы.

## Чего нельзя делать на этом сервере

| Нельзя | Почему |
|---|---|
| `apt upgrade nodejs`, `n`, `nvm` глобально | сломает соседние Node-проекты |
| `npm install -g ...` | меняет общий Node |
| `pm2 kill`, `pm2 restart all`, `pm2 delete all` | остановит чужие проекты |
| `systemctl restart nginx` без `nginx -t` | ошибка в конфиге уронит все сайты |
| правка чужих файлов в `sites-available`, `nginx.conf` | заденет соседей |
| `chmod`/`chown -R` на `/var/www/projects` | сломает права соседей |
| `rm`/`mv` в общей папке, кроме своей | |
| `certbot` без `-d наш_домен` | перевыпустит чужие сертификаты |
| открывать порт 4310 в фаерволе | сервис слушает только 127.0.0.1, наружу — через nginx |
| копировать `content.sqlite` с компьютера поверх серверной | потеряете рабочие данные |
