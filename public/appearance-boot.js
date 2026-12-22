(function () {
  var theme = 'dark', view = 'concise';
  var raw = null;
  try { raw = localStorage.getItem('lagent:appearance:boot:v1'); } catch (_) { /* 无存储时使用默认深色。 */ }
  try {
    if (raw) {
      var stored = JSON.parse(raw);
      theme = stored && (stored.theme === 'system' || stored.theme === 'light' || stored.theme === 'dark') ? stored.theme : 'dark';
    }
  } catch (_) { theme = 'dark'; }
  var dark = theme === 'dark' || (theme === 'system' && typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.view = view;
  if (theme !== 'system') document.documentElement.dataset.themeFix = '';
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#111214' : '#F3F4F6');
}());
