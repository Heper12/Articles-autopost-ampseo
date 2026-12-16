/* AMP Content: панель в блочном редакторе (без сборки). Галочка пишет мету amp_slug_confirm — сервер разрешит смену адреса
   только в этом сохранении; если адрес откатился, показываем предупреждение. */
(function (wp, data) {
  if (!wp || !wp.plugins || !wp.editPost) return;
  var el = wp.element.createElement;
  var select = wp.data.select;
  var dispatch = wp.data.dispatch;

  function Panel() {
    var meta = wp.data.useSelect(function (s) { return s('core/editor').getEditedPostAttribute('meta') || {}; }, []);
    return el(wp.editPost.PluginDocumentSettingPanel, { name: 'amp-content', title: 'AMP Content', initialOpen: true },
      el('p', null, 'Статья из сервиса «Амплитуда · Контент». Поля amp_* меняет только сервис; текст править можно — сервис увидит правку и не перезапишет её без подтверждения.'),
      data && data.changed ? el('p', null, el('strong', null, 'Текст уже изменён на сайте.')) : null,
      el(wp.components.CheckboxControl, {
        label: 'Я понимаю, что адрес (слаг) изменится — нужна перенастройка в сервисе',
        checked: !!meta.amp_slug_confirm,
        onChange: function (value) { dispatch('core/editor').editPost({ meta: Object.assign({}, meta, { amp_slug_confirm: value }) }); }
      }));
  }
  wp.plugins.registerPlugin('amp-content', { render: Panel });

  var wasSaving = false;
  var wantedSlug = null;
  wp.data.subscribe(function () {
    var editor = select('core/editor');
    var saving = editor.isSavingPost() && !editor.isAutosavingPost();
    if (saving && !wasSaving) wantedSlug = editor.getEditedPostAttribute('slug');
    if (!saving && wasSaving && wantedSlug) {
      var saved = editor.getCurrentPostAttribute('slug');
      if (saved && saved !== wantedSlug) {
        dispatch('core/notices').createWarningNotice('Адрес статьи AMP Content не изменён: отметьте «Я понимаю, что адрес изменится» в панели AMP Content и сохраните снова.', { id: 'amp-content-slug' });
        dispatch('core/editor').editPost({ slug: saved });
      }
      wantedSlug = null;
    }
    wasSaving = saving;
  });
})(window.wp, window.ampContentEditor);
