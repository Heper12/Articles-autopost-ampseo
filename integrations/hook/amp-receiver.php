<?php
/**
 * Приёмник «Амплитуда · Контент» — пример хука (docs/integration/HOOK_CONTRACT.md).
 * Сохраняет статьи как статические страницы: <AMP_DIR>/<slug>/index.html + картинки, индекс ampId → запись в .amp-index.json.
 *
 * SSH:  php amp-receiver.php publish < article.json      (status / delete / ping — так же)
 * HTTP: положите файл на сайт, задайте секрет (env AMP_HOOK_SECRET или константа ниже) и укажите URL в кабинете.
 * Под свою CMS замените функции amp_save() и amp_find() — остальное (подпись, формат ответа, checksum) оставьте.
 */
const AMP_VERSION = '1.1';
// Секрет HTTP-режима: env AMP_HOOK_SECRET или впишите сюда (не короче 16 символов).
const AMP_SECRET_FALLBACK = '';

function amp_dir() { return rtrim(getenv('AMP_DIR') ?: __DIR__ . '/blog', '/'); }
// Адрес сайта для полного url статьи (https://site.ru). Без него вернётся путь (/blog/slug/) — сервис дополнит его доменом сайта.
function amp_base_url() { return rtrim(getenv('AMP_BASE_URL') ?: '', '/'); }
function amp_checksum($html) { return hash('sha256', trim(preg_replace('/\s+/u', ' ', str_replace(array("\r\n", "\r"), "\n", (string)$html)))); }
function amp_index_file() { return amp_dir() . '/.amp-index.json'; }
function amp_index() { $f = amp_index_file(); return is_file($f) ? (json_decode(file_get_contents($f), true) ?: array()) : array(); }
function amp_esc($text) { return htmlspecialchars((string)$text, ENT_QUOTES, 'UTF-8'); }

function amp_find($ampId) {
  $index = amp_index();
  return isset($index[$ampId]) ? $index[$ampId] : null;
}

function amp_save(array $a) {
  if (!preg_match('/^[a-z0-9-]{1,120}$/', (string)($a['slug'] ?? ''))) throw new RuntimeException('bad slug');
  if (!preg_match('/^[\w-]{1,64}$/', (string)($a['ampId'] ?? ''))) throw new RuntimeException('bad ampId');
  $index = amp_index();
  $old = $index[$a['ampId']] ?? null;
  $slug = $a['slug'];
  $dir = amp_dir() . '/' . $slug;
  if (!is_dir($dir) && !mkdir($dir, 0755, true)) throw new RuntimeException('mkdir failed');
  $hero = '';
  foreach (($a['images'] ?? array()) as $role => $image) {
    if (!in_array($role, array('cover', 'hero'), true) || !isset($image['data'])) continue;
    $ext = array('image/jpeg' => 'jpg', 'image/png' => 'png', 'image/svg+xml' => 'svg')[$image['type'] ?? ''] ?? 'jpg';
    file_put_contents("$dir/$role.$ext", base64_decode($image['data']));
    if ($role === 'hero') $hero = "<p><img src=\"$role.$ext\" alt=\"" . amp_esc($a['title']) . "\"></p>\n";
  }
  $content = $hero . (string)$a['content'];
  $page = "<!DOCTYPE html>\n<html lang=\"ru\">\n<head>\n<meta charset=\"utf-8\">\n<title>" . amp_esc($a['metaTitle'] ?: $a['title']) . "</title>\n"
    . '<meta name="description" content="' . amp_esc($a['metaDescription']) . "\">\n<meta name=\"amp-id\" content=\"" . amp_esc($a['ampId']) . "\">\n</head>\n<body>\n<article>\n<h1>"
    . amp_esc($a['title']) . "</h1>\n<!--amp:content-->" . $content . "<!--/amp:content-->\n</article>\n</body>\n</html>\n";
  file_put_contents("$dir/index.html", $page);
  $url = amp_base_url() . ($a['section'] ?? '/blog/') . $slug . '/';
  $index[$a['ampId']] = array('remoteId' => $slug, 'url' => $url);
  file_put_contents(amp_index_file(), json_encode($index));
  return array('url' => $url, 'remoteId' => $slug, 'checksum' => amp_checksum($content), 'created' => $old === null);
}

function amp_status($ampId) {
  $found = amp_find($ampId);
  if (!$found) return array('exists' => false);
  $file = amp_dir() . '/' . $found['remoteId'] . '/index.html';
  if (!is_file($file)) return array('exists' => false);
  preg_match('/<!--amp:content-->([\s\S]*?)<!--\/amp:content-->/', file_get_contents($file), $m);
  return array('exists' => true, 'url' => $found['url'], 'checksum' => amp_checksum($m[1] ?? ''));
}

// Удаление статьи сервисом: папка статьи и запись в индексе. Чужие папки (не из индекса) не трогаются.
function amp_delete($ampId) {
  $index = amp_index();
  if (!isset($index[$ampId])) return array('exists' => false);
  $slug = (string)$index[$ampId]['remoteId'];
  if (!preg_match('/^[a-z0-9-]{1,120}$/', $slug)) throw new RuntimeException('bad slug');
  $dir = amp_dir() . '/' . $slug;
  if (is_dir($dir)) {
    foreach (glob($dir . '/*') ?: array() as $file) if (is_file($file)) unlink($file);
    @rmdir($dir);
  }
  unset($index[$ampId]);
  file_put_contents(amp_index_file(), json_encode($index));
  return array('exists' => true, 'removed' => true);
}

function amp_handle($action, array $input) {
  switch ($action) {
    case 'ping': return array('ok' => true, 'version' => AMP_VERSION);
    case 'publish': return amp_save($input);
    case 'status': return amp_status((string)($input['ampId'] ?? ''));
    case 'delete': return amp_delete((string)($input['ampId'] ?? ''));
  }
  throw new InvalidArgumentException('unknown action');
}

// Подпись: sha256=<hex HMAC-SHA256(secret, "<ts>.<nonce>.POST hook\n<тело>")>, окно 300 с.
function amp_verify($secret, $timestamp, $nonce, $body, $signature, $now = null) {
  $now = $now ?? time();
  if (strlen($secret) < 16 || !ctype_digit((string)$timestamp) || abs($now - (int)$timestamp) > 300 || !preg_match('/^[\w-]{16,64}$/', (string)$nonce)) return false;
  return hash_equals('sha256=' . hash_hmac('sha256', $timestamp . '.' . $nonce . ".POST hook\n" . $body, $secret), (string)$signature);
}

// Повтор запроса: nonce запоминается на 10 минут (файл во временном каталоге).
function amp_nonce_seen($nonce, $now = null) {
  $now = $now ?? time();
  $file = sys_get_temp_dir() . '/amp-receiver-nonces-' . md5(__FILE__) . '.json';
  $handle = fopen($file, 'c+');
  if (!$handle) return false;
  flock($handle, LOCK_EX);
  $seen = json_decode(stream_get_contents($handle) ?: '{}', true) ?: array();
  $seen = array_filter($seen, function ($at) use ($now) { return $at > $now - 600; });
  $repeat = isset($seen[$nonce]);
  $seen[$nonce] = $now;
  ftruncate($handle, 0); rewind($handle); fwrite($handle, json_encode($seen));
  flock($handle, LOCK_UN); fclose($handle);
  return $repeat;
}

if (PHP_SAPI === 'cli') {
  if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') !== __FILE__) return; // подключён как библиотека
  try {
    $input = json_decode(stream_get_contents(STDIN) ?: '{}', true);
    echo json_encode(amp_handle($argv[1] ?? '', is_array($input) ? $input : array()), JSON_UNESCAPED_UNICODE) . "\n";
    exit(0);
  } catch (Throwable $e) {
    echo json_encode(array('error' => $e->getMessage())) . "\n";
    exit(1);
  }
}

header('Content-Type: application/json; charset=utf-8');
$body = file_get_contents('php://input');
$secret = getenv('AMP_HOOK_SECRET') ?: AMP_SECRET_FALLBACK;
$nonce = (string)($_SERVER['HTTP_X_AMP_NONCE'] ?? '');
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' || !amp_verify($secret, $_SERVER['HTTP_X_AMP_TIMESTAMP'] ?? '', $nonce, $body, $_SERVER['HTTP_X_AMP_SIGNATURE'] ?? '') || amp_nonce_seen($nonce)) {
  http_response_code(401);
  echo json_encode(array('error' => 'bad signature'));
  exit;
}
try {
  $data = json_decode($body, true) ?: array();
  $action = (string)($data['action'] ?? '');
  echo json_encode(amp_handle($action, $action === 'publish' ? ($data['article'] ?? array()) : $data), JSON_UNESCAPED_UNICODE);
} catch (Throwable $e) {
  http_response_code(400);
  echo json_encode(array('error' => $e->getMessage()));
}
