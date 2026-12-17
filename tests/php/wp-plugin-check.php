<?php
// Unit-проверка логики плагина AMP Content на заглушках функций WordPress (без WordPress и сети).
// Запуск: php tests/php/wp-plugin-check.php web|cli <token> <timestamp> <nonce> <signature-from-node> <body>
// cli — эмуляция WP-CLI (цели wp-posts/wp-cpt-existing пишут amp_* через `wp post create --meta_input`).
define('ABSPATH', __DIR__ . '/');
if (($argv[1] ?? '') === 'cli') define('WP_CLI', true);
define('AMP_CONTENT_TESTING', true);
define('AMP_CONTENT_DIR', __DIR__ . '/../../integrations/wordpress/amp-content/');
define('AMP_CONTENT_VERSION', 'test');

$GLOBALS['filters'] = array(); $GLOBALS['posts'] = array(); $GLOBALS['meta'] = array(); $GLOBALS['options'] = array(); $GLOBALS['next'] = 100;
function add_filter($tag, $cb, $prio = 10, $args = 1) { $GLOBALS['filters'][$tag][] = array($cb, $args); }
function add_action($tag, $cb, $prio = 10, $args = 1) { add_filter($tag, $cb, $prio, $args); }
function apply_filters($tag, $value, ...$rest) { foreach ($GLOBALS['filters'][$tag] ?? array() as $f) $value = call_user_func_array($f[0], array_slice(array_merge(array($value), $rest), 0, $f[1])); return $value; }
function get_option($k, $d = false) { return $GLOBALS['options'][$k] ?? $d; }
function update_option($k, $v, $a = null) { $GLOBALS['options'][$k] = $v; return true; }
function meta_op($op, $id, $key, $value = null) {
  $check = apply_filters("{$op}_post_metadata", null, $id, $key, $value, '');
  if ($check !== null) return $check;
  if ($op === 'delete') unset($GLOBALS['meta'][$id][$key]); else $GLOBALS['meta'][$id][$key] = $value;
  return true;
}
function update_post_meta($id, $k, $v) { return meta_op('update', $id, $k, $v); }
function add_post_meta($id, $k, $v) { return meta_op('add', $id, $k, $v); }
function delete_post_meta($id, $k) { return meta_op('delete', $id, $k); }
function get_post_meta($id, $k, $single = true) { return $GLOBALS['meta'][$id][$k] ?? ''; }
function get_posts($q) { foreach ($GLOBALS['meta'] as $id => $m) if (($m[$q['meta_key']] ?? null) === $q['meta_value']) return array($id); return array(); }
function get_post($id) { return isset($GLOBALS['posts'][$id]) ? (object)$GLOBALS['posts'][$id] : null; }
function get_post_type($id) { return $GLOBALS['posts'][$id]['post_type'] ?? false; }
function wp_insert_post($p, $e = false) { $id = $GLOBALS['next']++; $p['ID'] = $id; $GLOBALS['posts'][$id] = $p; return $id; }
function wp_update_post($p, $e = false) { $GLOBALS['posts'][$p['ID']] = array_merge($GLOBALS['posts'][$p['ID']], $p); return $p['ID']; }
function wp_slash($v) { return $v; }
function wp_kses_post($v) { return preg_replace('#<script.*?</script>#is', '', $v); }
function wp_strip_all_tags($v) { return strip_tags($v); }
function wp_json_encode($v, $f = 0) { return json_encode($v, $f); }
function get_permalink($id) { return 'https://site.test/stati/' . $GLOBALS['posts'][$id]['post_name'] . '/'; }
function is_wp_error($v) { return $v instanceof WP_Error; }
function set_post_thumbnail($id, $a) { $GLOBALS['thumb'][$id] = $a; } function get_post_thumbnail_id($id) { return $GLOBALS['thumb'][$id] ?? 0; }
function wp_set_object_terms($id, $t, $tax) { $GLOBALS['terms'][$id] = $t; } function get_current_user_id() { return 1; }
function get_transient($k) { return $GLOBALS['transients'][$k] ?? false; } function set_transient($k, $v, $t = 0) { $GLOBALS['transients'][$k] = $v; }
function wp_upload_bits($name, $x, $bytes) { $GLOBALS['uploads'][] = $name; return array('file' => '/tmp/' . $name, 'error' => false); }
function wp_insert_attachment($a, $file, $parent) { $id = $GLOBALS['next']++; $GLOBALS['posts'][$id] = array('ID' => $id, 'post_type' => 'attachment'); return $id; }
function wp_generate_attachment_metadata($id, $f) { return array(); } function wp_update_attachment_metadata($id, $m) {} function get_the_title($id) { return 't'; }
function wp_delete_attachment($id, $force) { $GLOBALS['deleted'][] = $id; unset($GLOBALS['posts'][$id]); }
function register_post_meta() {} function delete_post_meta_stub() {}
function wp_trash_post($id) { $GLOBALS['trashed'][] = $id; $GLOBALS['posts'][$id]['post_status'] = 'trash'; return true; }
function wp_get_attachment_url($id) { return 'https://site.test/u/' . $id . '.jpg'; }
function esc_url($u) { return $u; } function esc_attr($v) { return htmlspecialchars($v, ENT_QUOTES); }
function current_user_can($c) { return false; }
class WP_Error { public $code; public $message; function __construct($c = '', $m = '', $d = null) { $this->code = $c; $this->message = $m; } function get_error_message() { return $this->message; } }
class Req { public $h; public $m; public $r; public $b; public $p; function __construct($h, $m, $r, $b, $p = array()) { $this->h = $h; $this->m = $m; $this->r = $r; $this->b = $b; $this->p = $p; }
  function get_header($k) { return $this->h[$k] ?? null; } function get_method() { return $this->m; } function get_route() { return $this->r; } function get_body() { return $this->b; }
  function get_param($k) { return $this->p[$k] ?? null; } }

require AMP_CONTENT_DIR . 'includes/functions.php';
require AMP_CONTENT_DIR . 'includes/class-amp-content.php';
AMP_Content::boot();

$results = array();
$ok = function ($name, $cond) use (&$results) { $results[$name] = (bool)$cond; };
if (defined('WP_CLI')) {
  // WP-CLI (`wp post create --meta_input` от сервиса) — поля amp_* пишутся, смена типа «вернуть в post» разрешена.
  $GLOBALS['posts'][5] = array('ID' => 5, 'post_type' => 'amp_article', 'post_name' => 's', 'post_content' => 'a');
  $ok('cli add amp_id', add_post_meta(5, 'amp_id', 'svc-1') === true && get_post_meta(5, 'amp_id') === 'svc-1');
  $ok('cli update amp_revision', update_post_meta(5, 'amp_revision', '3') === true);
  $data = AMP_Content::guard_post(array('post_type' => 'post', 'post_name' => 's2'), array('ID' => 5));
  $ok('cli type change allowed', $data['post_type'] === 'post' && $data['post_name'] === 's2');
  echo json_encode($results);
  exit;
}

// 1. Защита полей вне режима сервиса
$GLOBALS['posts'][1] = array('ID' => 1, 'post_type' => 'post', 'post_name' => 'x', 'post_content' => 'a');
$ok('add amp_* blocked', add_post_meta(1, 'amp_id', 'evil') === false && !isset($GLOBALS['meta'][1]['amp_id']));
$ok('other meta allowed', update_post_meta(1, 'color', 'red') === true && $GLOBALS['meta'][1]['color'] === 'red');

// 2. Публикация сервисом пишет поля; повтор — та же запись
$payload = array('ampId' => 'a1-b2', 'revision' => 2, 'title' => 'Заголовок', 'slug' => 'zagolovok', 'content' => "<p>Текст</p>\r\n<script>x</script>", 'metaTitle' => 'MT', 'metaDescription' => 'MD', 'cluster' => 'Тема', 'keywords' => array('к1'));
$first = AMP_Content::publish($payload);
$second = AMP_Content::publish(array_merge($payload, array('title' => 'Новый')));
$id = $first['id'];
$ok('publish created', $first['created'] === true && $second['created'] === false && $second['id'] === $id && count($GLOBALS['posts']) === 2);
$ok('meta written', get_post_meta($id, 'amp_id') === 'a1-b2' && get_post_meta($id, 'amp_source') === 'amp-content' && get_post_meta($id, 'amp_meta_title') === 'MT');
$ok('checksum of stored content', get_post_meta($id, 'amp_checksum') === amp_content_checksum("<p>Текст</p>\r\n") && $first['checksum'] === get_post_meta($id, 'amp_checksum'));
$ok('writing flag reset', amp_content_writing() === false);
$ok('cpt by default', get_post_type($id) === 'amp_article');

// 3. После публикации поля нельзя изменить/удалить вручную
$ok('update amp_checksum blocked', update_post_meta($id, 'amp_checksum', 'x') === false && get_post_meta($id, 'amp_checksum') === $first['checksum']);
$ok('delete amp_id blocked', delete_post_meta($id, 'amp_id') === false && get_post_meta($id, 'amp_id') === 'a1-b2');
$ok('hidden from custom fields', apply_filters('is_protected_meta', false, 'amp_links') === true && apply_filters('is_protected_meta', false, 'color') === false);

// 4. Правка текста на сайте → status.changed
$ok('status unchanged', AMP_Content::status('a1-b2')['changed'] === false);
$GLOBALS['posts'][$id]['post_content'] = '<p>Текст, поправленный редактором</p>';
$st = AMP_Content::status('a1-b2');
$ok('status changed', $st['exists'] === true && $st['changed'] === true);
$ok('status missing', AMP_Content::status('nope')['exists'] === false);

// 5. Смена типа записи и слага вручную откатывается
$data = AMP_Content::guard_post(array('post_type' => 'post', 'post_name' => 'drugoi'), array('ID' => $id));
$ok('type & slug reverted', $data['post_type'] === 'amp_article' && $data['post_name'] === 'zagolovok');
$_POST['amp_allow_slug_change'] = '1';
$data = AMP_Content::guard_post(array('post_type' => 'amp_article', 'post_name' => 'drugoi'), array('ID' => $id));
$ok('slug with confirmation', $data['post_name'] === 'drugoi');

// 6. Плохие данные
$ok('bad payload', is_wp_error(AMP_Content::publish(array('ampId' => 'x;rm', 'slug' => 'a', 'title' => 't', 'content' => ''))));

// 7. Картинки: повторная отправка той же картинки не создаёт вложение; новая — заменяет старую; обложку редактора не трогаем
$img = array('cover' => array('name' => 'c.jpg', 'type' => 'image/jpeg', 'data' => base64_encode('JPEG-1')), 'hero' => array('name' => 'h.jpg', 'type' => 'image/jpeg', 'data' => base64_encode('HERO-1')));
$GLOBALS['uploads'] = array();
$r = AMP_Content::publish(array_merge($payload, array('ampId' => 'img-1', 'slug' => 'img', 'images' => $img)));
AMP_Content::publish(array_merge($payload, array('ampId' => 'img-1', 'slug' => 'img', 'images' => $img)));
$ok('no duplicate attachments', count($GLOBALS['uploads']) === 2);
$cover = get_post_thumbnail_id($r['id']);
$img['cover']['data'] = base64_encode('JPEG-2');
AMP_Content::publish(array_merge($payload, array('ampId' => 'img-1', 'slug' => 'img', 'images' => $img)));
$ok('new cover replaces old', count($GLOBALS['uploads']) === 3 && get_post_thumbnail_id($r['id']) !== $cover && in_array($cover, $GLOBALS['deleted'] ?? array(), true));
$GLOBALS['thumb'][$r['id']] = 777; // редактор поставил свою обложку
$img['cover']['data'] = base64_encode('JPEG-3');
AMP_Content::publish(array_merge($payload, array('ampId' => 'img-1', 'slug' => 'img', 'images' => $img)));
$ok('editor cover kept', get_post_thumbnail_id($r['id']) === 777);
$GLOBALS['terms'][$r['id']] = 'Тема редактора';
AMP_Content::publish(array_merge($payload, array('ampId' => 'img-1', 'slug' => 'img', 'cluster' => 'Другая')));
$ok('terms only on create', $GLOBALS['terms'][$r['id']] === 'Тема редактора');

// 8. Блочный редактор: галочка из REST-запроса разрешает смену слага в этом сохранении
unset($_POST['amp_allow_slug_change']);
AMP_Content::rest_guard((object)array('ID' => $id), new Req(array(), 'POST', '', '', array('meta' => array('amp_slug_confirm' => true))));
$ok('rest confirm allows slug', AMP_Content::guard_post(array('post_type' => 'amp_article', 'post_name' => 'novyi'), array('ID' => $id))['post_name'] === 'novyi');
AMP_Content::rest_reset_confirm((object)array('ID' => $id));
AMP_Content::rest_guard((object)array('ID' => $id), new Req(array(), 'POST', '', '', array('meta' => array())));
$ok('rest without confirm reverts', AMP_Content::guard_post(array('post_type' => 'amp_article', 'post_name' => 'novyi2'), array('ID' => $id))['post_name'] === 'zagolovok');

// 10. Только картинки (1.1): текст и правки редактора не трогаются, hero в начале текста заменяется; удаление — в корзину
$GLOBALS['thumb'] = array();
$hp = array_merge($payload, array('ampId' => 'im-2', 'slug' => 'im2', 'options' => array('heroInContent' => true), 'images' => array('cover' => array('name' => 'c.jpg', 'type' => 'image/jpeg', 'data' => base64_encode('C1')), 'hero' => array('name' => 'h.jpg', 'type' => 'image/jpeg', 'data' => base64_encode('H1')))));
$pub = AMP_Content::publish($hp);
$pid = $pub['id'];
$ok('hero in content on publish', strpos($GLOBALS['posts'][$pid]['post_content'], '<p class="amp-hero"><img src="https://site.test/u/') === 0);
$hp['images']['hero']['data'] = base64_encode('H2');
$up = AMP_Content::update_images('im-2', $hp);
$content = $GLOBALS['posts'][$pid]['post_content'];
$ok('images: hero replaced once', $up['exists'] && substr_count($content, 'amp-hero') === 1 && strpos($content, '/u/' . get_post_meta($pid, 'amp_hero_id') . '.jpg') !== false);
$ok('images: checksum updated when untouched', $up['changed'] === false && get_post_meta($pid, 'amp_checksum') === amp_content_checksum($content));
$GLOBALS['posts'][$pid]['post_content'] = $content . '<p>Правка редактора</p>';
$hp['images']['hero']['data'] = base64_encode('H3');
$up2 = AMP_Content::update_images('im-2', $hp);
$ok('images: editor text kept, changed flag', $up2['changed'] === true && strpos($GLOBALS['posts'][$pid]['post_content'], 'Правка редактора') !== false && get_post_meta($pid, 'amp_checksum') !== amp_content_checksum($GLOBALS['posts'][$pid]['post_content']));
$ok('images: missing article', AMP_Content::update_images('nope', $hp)['exists'] === false);
$rm = AMP_Content::remove('im-2');
$ok('remove to trash', $rm['removed'] === true && in_array($pid, $GLOBALS['trashed'], true));
$ok('remove missing', AMP_Content::remove('nope')['exists'] === false);

// 9. HMAC: подпись из Node (метод + маршрут + nonce) проверяется плагином; повтор nonce, чужой маршрут/метод, просрочка — нет
list(, , $token, $ts, $nonce, $sig, $body) = $argv;
update_option('amp_content_settings', array('token' => $token));
$h = array('x-amp-signature' => $sig, 'x-amp-timestamp' => $ts, 'x-amp-nonce' => $nonce);
$ok('node signature valid', AMP_Content::authorize(new Req($h, 'POST', '/amp-content/v1/articles', $body)) === true);
$ok('replay rejected', is_wp_error(AMP_Content::authorize(new Req($h, 'POST', '/amp-content/v1/articles', $body))));
$GLOBALS['transients'] = array();
$ok('tampered body rejected', is_wp_error(AMP_Content::authorize(new Req($h, 'POST', '/amp-content/v1/articles', $body . ' '))));
$ok('other route rejected', is_wp_error(AMP_Content::authorize(new Req($h, 'PUT', '/amp-content/v1/articles/other', $body))));
$n2 = str_repeat('b', 32);
$getSig = amp_content_sign($token, $ts, $n2, 'GET', '/articles/a1-b2', '');
$ok('get signature valid', AMP_Content::authorize(new Req(array('x-amp-signature' => $getSig, 'x-amp-timestamp' => $ts, 'x-amp-nonce' => $n2), 'GET', '/amp-content/v1/articles/a1-b2', '')) === true);
$ok('expired rejected', !amp_content_verify($token, (string)((int)$ts - 1000), $nonce, 'POST', '/articles', $body, $sig));
$ok('no auth rejected', is_wp_error(AMP_Content::authorize(new Req(array(), 'POST', '/amp-content/v1/articles', $body))));

echo json_encode($results);
