<?php
/**
 * Чистые функции плагина (без зависимостей от WordPress, кроме вызываемых через function_exists) — их проверяют unit-тесты.
 */
if (!defined('ABSPATH') && !defined('AMP_CONTENT_TESTING')) exit;

/** Обязательные защищённые поля статьи сервиса. */
function amp_content_protected_keys() {
  return array('amp_id', 'amp_cluster', 'amp_keywords', 'amp_links', 'amp_revision', 'amp_checksum', 'amp_meta_title', 'amp_meta_description', 'amp_hero_id', 'amp_source');
}

function amp_content_is_protected($meta_key) {
  return in_array((string)$meta_key, amp_content_protected_keys(), true);
}

/**
 * Флаг «пишет сервис»: REST с подписью токена, WP-CLI (доступ к серверу = доступ сервиса: wp-posts/wp-cpt-existing пишут amp_* через
 * `wp post create --meta_input`) и импорт WordPress (WP_IMPORTING — перенос через «Инструменты → Импорт» сохраняет amp_*).
 * Защита — только от ручных правок в админке и REST без токена.
 */
function amp_content_writing($set = null) {
  static $writing = false;
  if ($set !== null) $writing = (bool)$set;
  return $writing || (defined('WP_CLI') && WP_CLI) || (defined('WP_IMPORTING') && WP_IMPORTING);
}

/**
 * Фильтр add/update/delete_post_metadata: для полей amp_* вне режима сервиса возвращает false (изменение отменено),
 * иначе — исходное значение $check (null = WordPress продолжает как обычно).
 */
function amp_content_guard_meta($check, $object_id = 0, $meta_key = '') {
  if (amp_content_is_protected($meta_key) && !amp_content_writing()) return false;
  return $check;
}

/** Checksum текста: sha256 от нормализованного HTML (как в сервисе и в контракте хука). */
function amp_content_checksum($html) {
  return hash('sha256', trim(preg_replace('/\s+/u', ' ', str_replace(array("\r\n", "\r"), "\n", (string)$html))));
}

/** Подпись: sha256=<hex HMAC-SHA256(token, "<ts>.<nonce>.<METHOD> <route>\n<body>")>; у GET body пустой. */
function amp_content_sign($token, $timestamp, $nonce, $method, $route, $body = '') {
  return 'sha256=' . hash_hmac('sha256', $timestamp . '.' . $nonce . '.' . strtoupper($method) . ' ' . $route . "\n" . $body, (string)$token);
}

/** Проверка подписи и окна времени (повтор nonce проверяет вызывающий — см. AMP_Content::authorize). */
function amp_content_verify($token, $timestamp, $nonce, $method, $route, $body, $signature, $now = null, $skew = 300) {
  $now = $now === null ? time() : $now;
  if (strlen((string)$token) < 16 || !ctype_digit((string)$timestamp) || abs($now - (int)$timestamp) > $skew) return false;
  if (!preg_match('/^[\w-]{16,64}$/', (string)$nonce)) return false;
  return hash_equals(amp_content_sign($token, $timestamp, $nonce, $method, $route, $body), (string)$signature);
}

/** Проверка входных данных статьи; возвращает текст ошибки или ''. */
function amp_content_validate_payload($p) {
  if (!is_array($p)) return 'Нет данных статьи.';
  if (!isset($p['ampId']) || !preg_match('/^[\w-]{1,64}$/', (string)$p['ampId'])) return 'Некорректный ampId.';
  if (!isset($p['slug']) || !preg_match('/^[a-z0-9-]{1,190}$/', (string)$p['slug'])) return 'Некорректный slug.';
  if (trim((string)($p['title'] ?? '')) === '') return 'Пустой заголовок.';
  if (!isset($p['content']) || !is_string($p['content'])) return 'Нет текста статьи.';
  return '';
}

/** Слаг раздела: латиница, цифры, дефис; пусто → stati. */
function amp_content_clean_slug($slug) {
  $slug = strtolower(trim((string)$slug, " /"));
  return preg_match('/^[a-z0-9-]{1,60}$/', $slug) ? $slug : 'stati';
}
