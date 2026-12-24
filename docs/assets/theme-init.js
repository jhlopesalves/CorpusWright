(function () {
  var kept;
  try { kept = localStorage.getItem('theme'); } catch (error) { /* The system's theme is used. */ }
  document.documentElement.dataset.theme = kept || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
})();
