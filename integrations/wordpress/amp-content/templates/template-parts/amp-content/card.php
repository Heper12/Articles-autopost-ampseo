<?php
/** Карточка статьи в архиве. Переопределение: template-parts/amp-content/card.php в теме. */
if (!defined('ABSPATH')) exit; ?>
<article <?php post_class('amp-card'); ?>>
  <a href="<?php the_permalink(); ?>"><?php the_post_thumbnail('medium_large'); ?><h2><?php the_title(); ?></h2></a>
  <p><?php echo esc_html(get_the_excerpt()); ?></p>
</article>
