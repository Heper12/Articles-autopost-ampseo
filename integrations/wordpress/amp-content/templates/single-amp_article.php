<?php
/**
 * Шаблон статьи AMP Content. Переопределение: скопируйте в тему как single-amp_article.php
 * (или amp-content/single-amp_article.php). Блоки — template-parts/amp-content/*.php.
 */
if (!defined('ABSPATH')) exit;
get_header(); ?>
<main id="primary" class="site-main amp-content">
<?php while (have_posts()) : the_post();
  amp_content_get_template_part('breadcrumbs');
  amp_content_get_template_part('content');
endwhile; ?>
</main>
<?php get_footer();
