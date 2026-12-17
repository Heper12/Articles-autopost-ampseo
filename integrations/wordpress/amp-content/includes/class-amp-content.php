<?php
if (!defined('ABSPATH')) exit;

/**
 * Ядро плагина: настройки, тип записей amp_article, защита полей amp_*, шаблоны, SEO, приём статей (REST/WP-CLI).
 */
class AMP_Content {
  const OPTION = 'amp_content_settings';
  const LOG = 'amp_content_log';
  const CPT = 'amp_article';
  const TAX = 'amp_topic';
  const NS = 'amp-content/v1';

  public static function defaults() {
    return array('mode' => 'cpt', 'slug' => 'stati', 'plural' => 'Статьи', 'singular' => 'Статья', 'post_type' => 'post', 'token' => '', 'seo_output' => 1);
  }

  public static function settings() {
    $value = get_option(self::OPTION, array());
    return array_merge(self::defaults(), is_array($value) ? $value : array());
  }

  /** Куда пишутся статьи: свой тип amp_article (режим cpt) или существующий тип сайта. */
  public static function target_post_type() {
    $s = self::settings();
    return $s['mode'] === 'cpt' ? self::CPT : ($s['post_type'] ?: 'post');
  }

  public static function boot() {
    add_action('init', array(__CLASS__, 'register'));
    add_action('rest_api_init', array(__CLASS__, 'routes'));
    foreach (array('add', 'update', 'delete') as $op) add_filter("{$op}_post_metadata", 'amp_content_guard_meta', 10, 3);
    add_filter('is_protected_meta', array(__CLASS__, 'hide_meta'), 10, 2);
    add_filter('wp_insert_post_data', array(__CLASS__, 'guard_post'), 10, 2);
    add_action('post_updated', array(__CLASS__, 'track_edit'), 10, 3);
    add_filter('template_include', array(__CLASS__, 'template'));
    add_filter('pre_get_document_title', array(__CLASS__, 'document_title'), 20);
    add_action('wp_head', array(__CLASS__, 'meta_description'), 1);
    add_action('enqueue_block_editor_assets', array(__CLASS__, 'editor_assets'));
  }

  public static function activate() {
    $s = self::settings();
    if (!$s['token']) { $s['token'] = wp_generate_password(40, false); update_option(self::OPTION, $s); }
    self::register();
    flush_rewrite_rules();
  }

  public static function register() {
    foreach (amp_content_protected_keys() as $key) {
      register_post_meta('', $key, array('single' => true, 'type' => 'string', 'show_in_rest' => false,
        'auth_callback' => function () { return amp_content_writing(); }));
    }
    // Подтверждение смены адреса из блочного редактора (панель «AMP Content»): разовый флаг, сбрасывается после сохранения.
    register_post_meta('', 'amp_slug_confirm', array('single' => true, 'type' => 'boolean', 'show_in_rest' => true, 'default' => false,
      'auth_callback' => function () { return current_user_can('edit_posts'); }));
    foreach (array_unique(array(self::CPT, self::target_post_type())) as $type) {
      add_filter("rest_pre_insert_{$type}", array(__CLASS__, 'rest_guard'), 10, 2);
      add_action("rest_after_insert_{$type}", array(__CLASS__, 'rest_reset_confirm'));
    }
    $s = self::settings();
    if ($s['mode'] !== 'cpt') return;
    register_post_type(self::CPT, array(
      'labels' => array('name' => $s['plural'], 'singular_name' => $s['singular'], 'menu_name' => $s['plural'], 'all_items' => $s['plural']),
      'public' => true, 'has_archive' => true, 'show_in_rest' => true, 'menu_icon' => 'dashicons-media-document',
      'rewrite' => array('slug' => amp_content_clean_slug($s['slug']), 'with_front' => false),
      'supports' => array('title', 'editor', 'thumbnail', 'excerpt', 'revisions', 'custom-fields'),
    ));
    register_taxonomy(self::TAX, self::CPT, array('label' => 'Темы', 'public' => true, 'show_in_rest' => true, 'hierarchical' => false,
      'rewrite' => array('slug' => amp_content_clean_slug($s['slug']) . '-tema')));
  }

  public static function hide_meta($protected, $key) {
    return amp_content_is_protected($key) ? true : $protected;
  }

  public static function is_service_post($post_id) {
    return $post_id && (string)get_post_meta($post_id, 'amp_id', true) !== '';
  }

  /** Тип записи сервиса не меняется вручную; слаг — только с подтверждением в метабоксе. */
  public static function guard_post($data, $postarr) {
    if (amp_content_writing() || empty($postarr['ID']) || !self::is_service_post($postarr['ID'])) return $data;
    $old = get_post($postarr['ID']);
    if (!$old) return $data;
    if ($data['post_type'] !== $old->post_type) {
      $data['post_type'] = $old->post_type;
      self::notice('Тип записи статьи AMP Content не изменён: смена типа ломает связь с сервисом. См. RULES.md → «Как вернуть статьи в post».');
    }
    if ($old->post_name && $data['post_name'] !== $old->post_name && empty($_POST['amp_allow_slug_change']) && !self::slug_confirmed()) {
      $data['post_name'] = $old->post_name;
      self::notice('Адрес (слаг) статьи AMP Content не изменён. Чтобы сменить, отметьте «Я понимаю, что адрес изменится» в блоке «Данные AMP Content».');
    }
    return $data;
  }

  /** Разовое разрешение смены слага в текущем запросе (REST блочного редактора). */
  public static function slug_confirmed($set = null) {
    static $confirmed = false;
    if ($set !== null) $confirmed = (bool)$set;
    return $confirmed;
  }

  /** Блочный редактор (REST): мета ещё не сохранена к моменту wp_insert_post_data — читаем галочку из запроса. */
  public static function rest_guard($prepared, $request) {
    if (empty($prepared->ID) || !self::is_service_post($prepared->ID)) return $prepared;
    $meta = $request->get_param('meta');
    self::slug_confirmed(!empty($meta['amp_slug_confirm']));
    return $prepared;
  }

  public static function rest_reset_confirm($post) {
    self::slug_confirmed(false);
    if (get_post_meta($post->ID, 'amp_slug_confirm', true)) delete_post_meta($post->ID, 'amp_slug_confirm');
  }

  /** Правка текста редактором: checksum не совпал → статья «изменена на сайте» (сервис не перезапишет без подтверждения). */
  public static function track_edit($post_id, $after, $before) {
    if (amp_content_writing() || !self::is_service_post($post_id) || $after->post_content === $before->post_content) return;
    self::log('edit', $post_id, 'Текст изменён на сайте пользователем ' . (function_exists('wp_get_current_user') ? wp_get_current_user()->user_login : ''));
  }

  /** Панель «AMP Content» в блочном редакторе: предупреждение, галочка подтверждения смены адреса, уведомление об откате. */
  public static function editor_assets() {
    $post_id = function_exists('get_the_ID') ? (int)get_the_ID() : 0;
    if (!self::is_service_post($post_id)) return;
    wp_enqueue_script('amp-content-editor', plugins_url('assets/editor.js', AMP_CONTENT_FILE), array('wp-plugins', 'wp-edit-post', 'wp-element', 'wp-components', 'wp-data', 'wp-notices'), AMP_CONTENT_VERSION, true);
    wp_localize_script('amp-content-editor', 'ampContentEditor', array('changed' => self::status(get_post_meta($post_id, 'amp_id', true))['changed']));
  }

  public static function notice($text) {
    if (function_exists('set_transient')) set_transient('amp_content_notice_' . get_current_user_id(), $text, 60);
  }

  // ——— Шаблоны: тема главнее плагина (как в WooCommerce) ———
  public static function locate($name) {
    $theme = locate_template(array($name, 'amp-content/' . $name));
    return $theme ?: AMP_CONTENT_DIR . 'templates/' . $name;
  }

  public static function template($template) {
    if (is_singular(self::CPT)) return self::locate('single-amp_article.php');
    if (is_post_type_archive(self::CPT) || is_tax(self::TAX)) return self::locate('archive-amp_article.php');
    return $template;
  }

  public static function template_part($slug, $args = array()) {
    $slug = preg_replace('/[^a-z0-9-]/', '', (string)$slug);
    $file = locate_template(array("template-parts/amp-content/$slug.php"));
    if (!$file) $file = AMP_CONTENT_DIR . "templates/template-parts/amp-content/$slug.php";
    if (is_file($file)) { extract(array('args' => $args)); include $file; }
  }

  // ——— SEO: Yoast / Rank Math, иначе выводим сами ———
  public static function seo_plugin() {
    if (defined('WPSEO_VERSION')) return 'yoast';
    if (class_exists('RankMath') || defined('RANK_MATH_VERSION')) return 'rankmath';
    return '';
  }

  public static function document_title($title) {
    if (self::seo_plugin() || !is_singular() || !self::settings()['seo_output']) return $title;
    $meta = (string)get_post_meta(get_queried_object_id(), 'amp_meta_title', true);
    return $meta !== '' ? $meta : $title;
  }

  public static function meta_description() {
    if (self::seo_plugin() || !is_singular() || !self::settings()['seo_output']) return;
    $meta = (string)get_post_meta(get_queried_object_id(), 'amp_meta_description', true);
    if ($meta !== '') echo '<meta name="description" content="' . esc_attr($meta) . "\">\n";
  }

  // ——— Журнал ———
  public static function log($action, $post_id, $note = '') {
    $log = get_option(self::LOG, array());
    if (!is_array($log)) $log = array();
    array_unshift($log, array('at' => gmdate('c'), 'action' => $action, 'post' => (int)$post_id, 'note' => (string)$note));
    update_option(self::LOG, array_slice($log, 0, 30), false);
  }

  // ——— Приём статей ———
  public static function find($amp_id) {
    $ids = get_posts(array('post_type' => 'any', 'post_status' => 'any', 'meta_key' => 'amp_id', 'meta_value' => (string)$amp_id, 'numberposts' => 1, 'fields' => 'ids', 'suppress_filters' => true));
    return $ids ? (int)$ids[0] : 0;
  }

  public static function status($amp_id) {
    $id = self::find($amp_id);
    if (!$id) return array('exists' => false);
    $post = get_post($id);
    $checksum = amp_content_checksum($post->post_content);
    return array('exists' => true, 'id' => $id, 'url' => get_permalink($id), 'checksum' => $checksum,
      'changed' => $checksum !== (string)get_post_meta($id, 'amp_checksum', true), 'revision' => (int)get_post_meta($id, 'amp_revision', true));
  }

  /**
   * Создать/обновить статью. $allow_paths — картинки из локальных файлов (только WP-CLI).
   * @return array|WP_Error {id, url, checksum, created}
   */
  public static function publish($p, $allow_paths = false) {
    $error = amp_content_validate_payload($p);
    if ($error) return new WP_Error('amp_bad_payload', $error, array('status' => 400));
    $existing = self::find($p['ampId']);
    amp_content_writing(true);
    try {
      $postarr = array(
        'post_title' => wp_strip_all_tags($p['title']), 'post_name' => $p['slug'], 'post_excerpt' => (string)($p['lead'] ?? ''),
        'post_content' => wp_kses_post($p['content']), 'post_status' => 'publish', 'post_type' => $existing ? get_post_type($existing) : self::target_post_type(),
      );
      if ($existing) $postarr['ID'] = $existing;
      $id = $existing ? wp_update_post(wp_slash($postarr), true) : wp_insert_post(wp_slash($postarr), true);
      if (is_wp_error($id)) return $id;
      $meta = array(
        'amp_id' => $p['ampId'], 'amp_source' => 'amp-content', 'amp_revision' => (string)(int)($p['revision'] ?? 0), 'amp_cluster' => (string)($p['cluster'] ?? ''),
        'amp_keywords' => wp_json_encode(array_values((array)($p['keywords'] ?? array())), JSON_UNESCAPED_UNICODE),
        'amp_links' => wp_json_encode(array_values((array)($p['links'] ?? array())), JSON_UNESCAPED_UNICODE),
        'amp_meta_title' => (string)($p['metaTitle'] ?? ''), 'amp_meta_description' => (string)($p['metaDescription'] ?? ''),
      );
      $options = (array)($p['options'] ?? array());
      self::apply_images($id, $p, $allow_paths, $meta);
      if (!empty($options['heroInContent']) && !empty($meta['amp_hero_id']) && function_exists('wp_get_attachment_url')) {
        $hero_url = wp_get_attachment_url((int)$meta['amp_hero_id']);
        if ($hero_url) wp_update_post(wp_slash(array('ID' => $id, 'post_content' => self::hero_block($hero_url, $p['title']) . wp_kses_post($p['content']))));
      }
      $seo = self::seo_plugin();
      if ($seo === 'yoast') { update_post_meta($id, '_yoast_wpseo_title', $meta['amp_meta_title']); update_post_meta($id, '_yoast_wpseo_metadesc', $meta['amp_meta_description']); }
      if ($seo === 'rankmath') { update_post_meta($id, 'rank_math_title', $meta['amp_meta_title']); update_post_meta($id, 'rank_math_description', $meta['amp_meta_description']); }
      // Тема (amp_topic) — только при создании: ручные правки тем повторная отправка не трогает.
      if (!$existing && get_post_type($id) === self::CPT && !empty($p['cluster'])) wp_set_object_terms($id, (string)$p['cluster'], self::TAX);
      $checksum = amp_content_checksum(get_post($id)->post_content);
      $meta['amp_checksum'] = $checksum;
      foreach ($meta as $key => $value) update_post_meta($id, $key, wp_slash($value));
      self::log($existing ? 'update' : 'create', $id, (string)$p['title']);
      return array('id' => (int)$id, 'url' => get_permalink($id), 'checksum' => $checksum, 'created' => !$existing);
    } finally {
      amp_content_writing(false);
    }
  }

  public static function hero_block($url, $title) {
    return '<p class="amp-hero"><img src="' . esc_url($url) . '" alt="' . esc_attr(wp_strip_all_tags((string)$title)) . '"></p>' . "\n";
  }

  /**
   * Картинки статьи: та же картинка (sha1) не грузится повторно; изображение записи, заменённое редактором, не трогаем.
   * options.featured: cover | hero | none — какая картинка станет изображением записи. $meta получает amp_hero_id.
   */
  private static function apply_images($id, $p, $allow_paths, &$meta) {
    $options = (array)($p['options'] ?? array());
    $featured_role = in_array($options['featured'] ?? 'cover', array('cover', 'hero', 'none'), true) ? ($options['featured'] ?? 'cover') : 'cover';
    if (!isset($meta['amp_hero_id']) && get_post_meta($id, 'amp_hero_id', true)) $meta['amp_hero_id'] = (string)get_post_meta($id, 'amp_hero_id', true);
    foreach ((array)($p['images'] ?? array()) as $role => $image) {
      if (!in_array($role, array('cover', 'hero'), true)) continue;
      $bytes = self::image_bytes($image, $allow_paths);
      if ($bytes === '') continue;
      $hash = sha1($bytes);
      $previous = (int)get_post_meta($id, $role === 'cover' ? '_amp_cover_id' : 'amp_hero_id', true);
      $reused = $previous && (string)get_post_meta($previous, '_amp_hash', true) === $hash;
      $attachment = $reused ? $previous : self::attach($id, $image, $bytes, $hash);
      if (!$attachment) continue;
      if ($role === 'cover') update_post_meta($id, '_amp_cover_id', $attachment);
      else $meta['amp_hero_id'] = (string)$attachment;
      if ($role === $featured_role) {
        $thumbnail = (int)get_post_thumbnail_id($id);
        $ours = array((int)get_post_meta($id, '_amp_cover_id', true), (int)($meta['amp_hero_id'] ?? 0), $previous);
        $editor_changed = $thumbnail && !in_array($thumbnail, $ours, true);
        if (!$editor_changed) set_post_thumbnail($id, $attachment);
      }
      if (!$reused && $previous && (int)get_post_thumbnail_id($id) !== $previous) wp_delete_attachment($previous, true);
    }
  }

  /**
   * Только картинки (сервис 1.1+): изображение записи и картинка в начале текста. Остальной текст и правки редактора не трогаются.
   * @return array {exists, id, checksum, changed} — changed: текст правили на сайте (метку checksum не обновляем).
   */
  public static function update_images($amp_id, $p, $allow_paths = false) {
    $id = self::find($amp_id);
    if (!$id) return array('exists' => false);
    amp_content_writing(true);
    try {
      $post = get_post($id);
      $changed = amp_content_checksum($post->post_content) !== (string)get_post_meta($id, 'amp_checksum', true);
      $old_hero = (int)get_post_meta($id, 'amp_hero_id', true);
      $meta = array();
      self::apply_images($id, $p, $allow_paths, $meta);
      $options = (array)($p['options'] ?? array());
      $hero = (int)($meta['amp_hero_id'] ?? 0);
      if (!empty($options['heroInContent']) && $hero && $hero !== $old_hero && function_exists('wp_get_attachment_url')) {
        $url = wp_get_attachment_url($hero);
        $content = (string)$post->post_content;
        $block = self::hero_block($url, $post->post_title);
        $next = preg_match('~^<p class="amp-hero">.*?</p>\n?~s', $content) ? preg_replace('~^<p class="amp-hero">.*?</p>\n?~s', $block, $content, 1) : $block . $content;
        wp_update_post(wp_slash(array('ID' => $id, 'post_content' => $next)));
      }
      if ($hero) update_post_meta($id, 'amp_hero_id', (string)$hero);
      $checksum = amp_content_checksum(get_post($id)->post_content);
      if (!$changed) update_post_meta($id, 'amp_checksum', $checksum);
      self::log('images', $id, 'Картинки обновлены сервисом');
      return array('exists' => true, 'id' => (int)$id, 'checksum' => $checksum, 'changed' => $changed);
    } finally {
      amp_content_writing(false);
    }
  }

  /** Удаление статьи сервисом — в корзину (восстанавливается из админки). */
  public static function remove($amp_id) {
    $id = self::find($amp_id);
    if (!$id) return array('exists' => false);
    amp_content_writing(true);
    try { $ok = (bool)wp_trash_post($id); } finally { amp_content_writing(false); }
    self::log('delete', $id, 'Статья удалена сервисом (в корзину)');
    return array('exists' => true, 'removed' => $ok, 'id' => (int)$id);
  }

  /** Байты картинки: base64 (data) или путь (только CLI); SVG в медиатеку не грузим (безопасность). */
  private static function image_bytes($image, $allow_paths) {
    if (!in_array((string)($image['type'] ?? ''), array('image/jpeg', 'image/png'), true)) return '';
    if (isset($image['data'])) $bytes = base64_decode((string)$image['data'], true);
    elseif ($allow_paths && isset($image['path']) && is_file($image['path'])) $bytes = file_get_contents($image['path']);
    else return '';
    return $bytes && strlen($bytes) <= 15 * 1024 * 1024 ? $bytes : '';
  }

  private static function attach($post_id, $image, $bytes, $hash) {
    $types = array('image/jpeg' => 'jpg', 'image/png' => 'png');
    $type = (string)$image['type'];
    $name = preg_replace('/[^a-z0-9.-]/', '', strtolower((string)($image['name'] ?? 'amp.' . $types[$type])));
    $upload = wp_upload_bits($name ?: 'amp.' . $types[$type], null, $bytes);
    if (!empty($upload['error'])) return 0;
    $attachment = wp_insert_attachment(array('post_mime_type' => $type, 'post_title' => get_the_title($post_id), 'post_status' => 'inherit'), $upload['file'], $post_id);
    if (is_wp_error($attachment) || !$attachment) return 0;
    require_once ABSPATH . 'wp-admin/includes/image.php';
    wp_update_attachment_metadata($attachment, wp_generate_attachment_metadata($attachment, $upload['file']));
    update_post_meta($attachment, '_amp_hash', $hash);
    return (int)$attachment;
  }

  // ——— REST: amp-content/v1 ———
  public static function routes() {
    $auth = array(__CLASS__, 'authorize');
    register_rest_route(self::NS, '/articles', array('methods' => 'POST', 'callback' => array(__CLASS__, 'rest_publish'), 'permission_callback' => $auth));
    register_rest_route(self::NS, '/articles/(?P<id>[\w-]{1,64})', array(
      array('methods' => 'GET', 'callback' => array(__CLASS__, 'rest_status'), 'permission_callback' => $auth),
      array('methods' => 'PUT', 'callback' => array(__CLASS__, 'rest_publish'), 'permission_callback' => $auth),
      array('methods' => 'DELETE', 'callback' => function ($request) { return rest_ensure_response(self::remove($request->get_param('id'))); }, 'permission_callback' => $auth),
    ));
    register_rest_route(self::NS, '/articles/(?P<id>[\w-]{1,64})/images', array('methods' => 'POST', 'permission_callback' => $auth, 'callback' => function ($request) {
      $payload = json_decode($request->get_body(), true);
      return rest_ensure_response(self::update_images($request->get_param('id'), is_array($payload) ? $payload : array(), false));
    }));
    register_rest_route(self::NS, '/ping', array('methods' => 'GET', 'callback' => function () {
      return array('ok' => true, 'version' => AMP_CONTENT_VERSION, 'postType' => self::target_post_type());
    }, 'permission_callback' => $auth));
  }

  /** HMAC-подпись токеном (метод + маршрут + nonce, повтор nonce в окне отклоняется) или Application Password с правом edit_others_posts. */
  public static function authorize($request) {
    $signature = $request->get_header('x-amp-signature');
    if ($signature) {
      $route = substr($request->get_route(), strlen('/' . self::NS));
      $method = $request->get_method();
      $nonce = (string)$request->get_header('x-amp-nonce');
      $valid = amp_content_verify(self::settings()['token'], (string)$request->get_header('x-amp-timestamp'), $nonce, $method, $route,
        $method === 'GET' ? '' : $request->get_body(), $signature);
      if (!$valid) return new WP_Error('amp_bad_signature', 'Неверная подпись запроса.', array('status' => 401));
      $key = 'amp_nonce_' . md5($nonce);
      if (get_transient($key)) return new WP_Error('amp_replay', 'Повтор запроса отклонён.', array('status' => 401));
      set_transient($key, 1, 600);
      return true;
    }
    return current_user_can('edit_others_posts') ? true : new WP_Error('amp_forbidden', 'Нужна подпись X-AMP-Signature или Application Password.', array('status' => 401));
  }

  public static function rest_publish($request) {
    $payload = json_decode($request->get_body(), true);
    if (is_array($payload) && $request->get_param('id')) $payload['ampId'] = $request->get_param('id');
    $result = self::publish($payload, false);
    return is_wp_error($result) ? $result : rest_ensure_response($result);
  }

  public static function rest_status($request) {
    $status = self::status($request->get_param('id'));
    return $status['exists'] ? rest_ensure_response($status) : new WP_REST_Response($status, 404);
  }
}
