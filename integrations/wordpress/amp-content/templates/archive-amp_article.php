<?php
/** Архив раздела статей AMP Content. Переопределение: archive-amp_article.php в теме. */
if (!defined('ABSPATH')) exit;
get_header(); ?>
<main id="primary" class="site-main amp-content amp-content-archive">
  <h1><?php echo esc_html(post_type_archive_title('', false) ?: single_term_title('', false)); ?></h1>
  <?php if (have_posts()) : while (have_posts()) : the_post(); amp_content_get_template_part('card'); endwhile; the_posts_pagination(); else : ?>
    <p>Статей пока нет.</p>
  <?php endif; ?>
</main>
<?php get_footer();
