<?php
if (!defined('ABSPATH')) exit;

/**
 * WP-CLI: wp amp-content publish <file.json> | images <file.json> | delete <ampId> | status <ampId> | ping
 * Вывод — одна строка JSON (её читает сервис по SSH).
 */
class AMP_Content_CLI {
  /**
   * Опубликовать или обновить статью из JSON-файла.
   * ## OPTIONS
   * <file>
   * : Путь к JSON статьи (формат — docs/integration/HOOK_CONTRACT.md).
   */
  public function publish($args) {
    $file = $args[0] ?? '';
    if (!is_file($file)) WP_CLI::error('Файл не найден.');
    $result = AMP_Content::publish(json_decode(file_get_contents($file), true), true);
    if (is_wp_error($result)) WP_CLI::error($result->get_error_message());
    WP_CLI::line(wp_json_encode($result, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
  }

  /**
   * Состояние статьи на сайте (checksum, изменена ли).
   * ## OPTIONS
   * <ampId>
   */
  public function status($args) {
    WP_CLI::line(wp_json_encode(AMP_Content::status($args[0] ?? ''), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
  }

  /**
   * Обновить только картинки статьи (изображение записи и картинку в начале текста).
   * ## OPTIONS
   * <file>
   */
  public function images($args) {
    $file = $args[0] ?? '';
    if (!is_file($file)) WP_CLI::error('Файл не найден.');
    $payload = json_decode(file_get_contents($file), true);
    WP_CLI::line(wp_json_encode(AMP_Content::update_images((string)($payload['ampId'] ?? ''), is_array($payload) ? $payload : array(), true), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
  }

  /**
   * Удалить статью сервиса (в корзину).
   * ## OPTIONS
   * <ampId>
   */
  public function delete($args) {
    WP_CLI::line(wp_json_encode(AMP_Content::remove($args[0] ?? ''), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
  }

  /** Проверка, что плагин активен. */
  public function ping() {
    WP_CLI::line(wp_json_encode(array('ok' => true, 'version' => AMP_CONTENT_VERSION, 'postType' => AMP_Content::target_post_type())));
  }
}
WP_CLI::add_command('amp-content', 'AMP_Content_CLI');
