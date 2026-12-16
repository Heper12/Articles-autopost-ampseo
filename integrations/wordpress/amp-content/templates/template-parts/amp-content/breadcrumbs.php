<?php
/** Хлебные крошки. Переопределение: template-parts/amp-content/breadcrumbs.php в теме (или выведите крошки Yoast/Rank Math). */
if (!defined('ABSPATH')) exit;
$archive = get_post_type_archive_link(get_post_type()); ?>
<nav class="amp-breadcrumbs"><a href="<?php echo esc_url(home_url('/')); ?>">Главная</a>
<?php if ($archive) : ?> → <a href="<?php echo esc_url($archive); ?>"><?php echo esc_html(get_post_type_object(get_post_type())->labels->name); ?></a><?php endif; ?></nav>
