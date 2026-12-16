<?php
/** Тело статьи. Переопределение: template-parts/amp-content/content.php в теме. */
if (!defined('ABSPATH')) exit;
$hero = (int)get_post_meta(get_the_ID(), 'amp_hero_id', true); ?>
<article id="post-<?php the_ID(); ?>" <?php post_class('amp-article'); ?>>
  <?php if ($hero) echo wp_get_attachment_image($hero, 'full', false, array('class' => 'amp-article__hero')); ?>
  <h1 class="amp-article__title"><?php the_title(); ?></h1>
  <div class="amp-article__meta"><?php echo esc_html(get_the_date()); ?></div>
  <?php if (has_excerpt()) : ?><p class="amp-article__lead"><?php echo esc_html(get_the_excerpt()); ?></p><?php endif; ?>
  <div class="amp-article__content"><?php the_content(); ?></div>
</article>
