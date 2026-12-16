<?php
/**
 * Plugin Name: AMP Content
 * Description: Приём статей от сервиса «Амплитуда · Контент»: отдельный раздел статей, защищённые поля amp_*, REST с HMAC и WP-CLI.
 * Version: 1.0.0
 * Requires at least: 5.8
 * Requires PHP: 7.4
 * Author: Амплитуда
 * License: GPL-2.0-or-later
 * Text Domain: amp-content
 */
if (!defined('ABSPATH')) exit;

define('AMP_CONTENT_VERSION', '1.0.0');
define('AMP_CONTENT_FILE', __FILE__);
define('AMP_CONTENT_DIR', plugin_dir_path(__FILE__));

require_once AMP_CONTENT_DIR . 'includes/functions.php';
require_once AMP_CONTENT_DIR . 'includes/class-amp-content.php';
require_once AMP_CONTENT_DIR . 'includes/class-amp-content-admin.php';
if (defined('WP_CLI') && WP_CLI) require_once AMP_CONTENT_DIR . 'includes/class-amp-content-cli.php';

AMP_Content::boot();
if (is_admin()) AMP_Content_Admin::boot();
register_activation_hook(__FILE__, array('AMP_Content', 'activate'));
register_deactivation_hook(__FILE__, 'flush_rewrite_rules');

/** Шаблонная часть: тема (template-parts/amp-content/<slug>.php) главнее плагина. */
function amp_content_get_template_part($slug, $args = array()) {
  AMP_Content::template_part($slug, $args);
}
