<?php
// Удаление плагина: только настройки и журнал. Статьи, их поля amp_* и картинки остаются (см. RULES.md).
if (!defined('WP_UNINSTALL_PLUGIN')) exit;
delete_option('amp_content_settings');
delete_option('amp_content_log');
