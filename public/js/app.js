// Small helpers. The site works without this file; it only adds copy buttons and the email panel toggle.
document.addEventListener('click', function (e) {
  var copy = e.target.closest('[data-copy]');
  if (copy) {
    var text = copy.getAttribute('data-copy');
    var done = function () { var old = copy.textContent; copy.textContent = 'Copied'; setTimeout(function () { copy.textContent = old; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { window.prompt('Copy this:', text); });
    else window.prompt('Copy this:', text);
    return;
  }
  var tog = e.target.closest('[data-toggle]');
  if (tog) {
    var panel = document.getElementById(tog.getAttribute('data-toggle'));
    if (panel) { panel.classList.toggle('hidden'); tog.setAttribute('aria-expanded', String(!panel.classList.contains('hidden'))); }
  }
});

// A dropdown marked data-autosubmit sends its form as soon as a choice is made. Without this file the Search button still works.
document.addEventListener('change', function (e) {
  var el = e.target.closest('[data-autosubmit]');
  if (el && el.form) el.form.submit();
});

// Front page numbers count up once when the page opens (skipped for people who prefer less movement).
(function () {
  var nodes = document.querySelectorAll('[data-count]');
  if (!nodes.length || !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  nodes.forEach(function (el) {
    var end = parseInt(el.getAttribute('data-count'), 10);
    if (!(end > 0)) return;
    var start = null;
    function step(t) {
      if (start === null) start = t;
      var p = Math.min(1, (t - start) / 900);
      el.textContent = String(Math.round(end * (1 - Math.pow(1 - p, 3))));
      if (p < 1) requestAnimationFrame(step); else el.textContent = String(end);
    }
    el.textContent = '0';
    requestAnimationFrame(step);
  });
})();
