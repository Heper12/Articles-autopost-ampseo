<?php
if (!defined('ABSPATH')) exit;

/** Админка: метабокс «Данные AMP Content» (только чтение), страница настроек, уведомления. */
class AMP_Content_Admin {
  public static function boot() {
    add_action('add_meta_boxes', array(__CLASS__, 'metabox'));
    add_action('admin_menu', array(__CLASS__, 'menu'));
    add_action('admin_init', array(__CLASS__, 'save_settings'));
    add_action('admin_notices', array(__CLASS__, 'notices'));
  }

  public static function metabox() {
    $types = array_unique(array(AMP_Content::CPT, AMP_Content::target_post_type()));
    foreach ($types as $type) add_meta_box('amp-content-data', 'Данные AMP Content', array(__CLASS__, 'render_metabox'), $type, 'side', 'high');
  }

  public static function render_metabox($post) {
    if (!AMP_Content::is_service_post($post->ID)) { echo '<p>Эта запись создана не сервисом — поля AMP Content не используются.</p>'; return; }
    $status = AMP_Content::status(get_post_meta($post->ID, 'amp_id', true));
    echo '<p><strong>' . ($status['changed'] ? 'Текст изменён на сайте' : 'Текст совпадает с сервисом') . '</strong></p><table class="widefat striped"><tbody>';
    $labels = array('amp_id' => 'ID в сервисе', 'amp_revision' => 'Ревизия', 'amp_cluster' => 'Тема', 'amp_keywords' => 'Ключевые фразы',
      'amp_meta_title' => 'SEO title', 'amp_meta_description' => 'SEO description', 'amp_hero_id' => 'Hero (ID медиа)', 'amp_checksum' => 'Checksum', 'amp_source' => 'Источник');
    foreach ($labels as $key => $label) {
      $value = (string)get_post_meta($post->ID, $key, true);
      if ($key === 'amp_checksum') $value = substr($value, 0, 12) . '…';
      echo '<tr><th style="width:40%">' . esc_html($label) . '</th><td style="word-break:break-word">' . esc_html($value) . '</td></tr>';
    }
    echo '</tbody></table><p class="description">Поля только для чтения: их меняет сервис. Правка текста разрешена — сервис увидит её и не перезапишет без подтверждения.</p>';
    echo '<p><label><input type="checkbox" name="amp_allow_slug_change" value="1"> Я понимаю, что адрес изменится (нужна перенастройка в сервисе)</label></p>';
  }

  public static function menu() {
    add_options_page('AMP Content', 'AMP Content', 'manage_options', 'amp-content', array(__CLASS__, 'page'));
  }

  public static function save_settings() {
    if (empty($_POST['amp_content_save']) || !current_user_can('manage_options')) return;
    check_admin_referer('amp_content_settings');
    $s = AMP_Content::settings();
    $old_slug = $s['slug'];
    $s['mode'] = ($_POST['mode'] ?? 'cpt') === 'existing' ? 'existing' : 'cpt';
    $s['slug'] = amp_content_clean_slug(wp_unslash($_POST['slug'] ?? 'stati'));
    $s['plural'] = sanitize_text_field(wp_unslash($_POST['plural'] ?? 'Статьи')) ?: 'Статьи';
    $s['singular'] = sanitize_text_field(wp_unslash($_POST['singular'] ?? 'Статья')) ?: 'Статья';
    $s['post_type'] = sanitize_key(wp_unslash($_POST['post_type'] ?? 'post')) ?: 'post';
    $s['seo_output'] = empty($_POST['seo_output']) ? 0 : 1;
    if (!empty($_POST['regenerate_token']) || !$s['token']) $s['token'] = wp_generate_password(40, false);
    update_option(AMP_Content::OPTION, $s);
    if ($old_slug !== $s['slug']) { AMP_Content::register(); flush_rewrite_rules(); }
    add_settings_error('amp-content', 'saved', 'Настройки сохранены.', 'updated');
  }

  public static function page() {
    $s = AMP_Content::settings();
    $types = get_post_types(array('public' => true), 'objects');
    $log = get_option(AMP_Content::LOG, array());
    $rest = rest_url(AMP_Content::NS);
    settings_errors('amp-content');
    echo '<div class="wrap"><h1>AMP Content</h1><form method="post">';
    wp_nonce_field('amp_content_settings');
    echo '<table class="form-table"><tbody>';
    echo '<tr><th>Режим</th><td><label><input type="radio" name="mode" value="cpt" ' . checked($s['mode'], 'cpt', false) . '> Свой раздел (тип записей amp_article)</label><br>'
      . '<label><input type="radio" name="mode" value="existing" ' . checked($s['mode'], 'existing', false) . '> Существующий тип записей сайта</label></td></tr>';
    echo '<tr><th>Слаг раздела</th><td><code>' . esc_html(home_url('/')) . '</code><input name="slug" value="' . esc_attr($s['slug']) . '" class="regular-text" pattern="[a-z0-9-]+"><code>/</code>'
      . '<p class="description">Например stati, poleznoe. После смены — перенастройте раздел в сервисе.</p></td></tr>';
    echo '<tr><th>Название раздела</th><td><input name="plural" value="' . esc_attr($s['plural']) . '"> / <input name="singular" value="' . esc_attr($s['singular']) . '"></td></tr>';
    echo '<tr><th>Тип записей (режим «существующий»)</th><td><select name="post_type">';
    foreach ($types as $type) if ($type->name !== 'attachment') echo '<option value="' . esc_attr($type->name) . '" ' . selected($s['post_type'], $type->name, false) . '>' . esc_html($type->label . ' (' . $type->name . ')') . '</option>';
    echo '</select></td></tr>';
    echo '<tr><th>SEO</th><td><label><input type="checkbox" name="seo_output" value="1" ' . checked($s['seo_output'], 1, false) . '> Выводить title/description, если нет Yoast или Rank Math</label>'
      . '<p class="description">Сейчас: ' . esc_html(AMP_Content::seo_plugin() ?: 'SEO-плагина нет') . '.</p></td></tr>';
    echo '<tr><th>Токен сервиса</th><td><code>' . esc_html(substr($s['token'], 0, 4)) . '••••' . esc_html(substr($s['token'], -4)) . '</code> '
      . '<button type="button" class="button" onclick="navigator.clipboard.writeText(' . esc_attr(wp_json_encode($s['token'])) . ')">Скопировать</button> '
      . '<label><input type="checkbox" name="regenerate_token" value="1"> Сгенерировать новый</label>'
      . '<p class="description">Вставьте токен в кабинете сервиса: цель «WordPress · плагин AMP Content», способ REST.</p></td></tr>';
    echo '<tr><th>Адрес REST</th><td><code>' . esc_html($rest) . '</code><p class="description">Проверка связи — кнопка «Проверить» в кабинете сервиса (запрос GET /ping с подписью).'
      . (get_option('permalink_structure') ? '' : ' <strong>Включите постоянные ссылки (Настройки → Постоянные ссылки), иначе раздел не откроется.</strong>') . '</p></td></tr>';
    echo '</tbody></table><p><button class="button button-primary" name="amp_content_save" value="1">Сохранить</button></p></form>';
    echo '<h2>Журнал последних публикаций</h2><table class="widefat striped"><thead><tr><th>Когда</th><th>Действие</th><th>Запись</th><th>Примечание</th></tr></thead><tbody>';
    if (!$log) echo '<tr><td colspan="4">Пока пусто.</td></tr>';
    foreach ((array)$log as $row) {
      $link = $row['post'] ? '<a href="' . esc_url(get_edit_post_link($row['post'])) . '">#' . (int)$row['post'] . '</a>' : '';
      echo '<tr><td>' . esc_html($row['at']) . '</td><td>' . esc_html($row['action']) . '</td><td>' . $link . '</td><td>' . esc_html($row['note']) . '</td></tr>';
    }
    echo '</tbody></table></div>';
  }

  public static function notices() {
    $key = 'amp_content_notice_' . get_current_user_id();
    $text = get_transient($key);
    if (!$text) return;
    delete_transient($key);
    echo '<div class="notice notice-warning is-dismissible"><p>' . esc_html($text) . '</p></div>';
  }
}
