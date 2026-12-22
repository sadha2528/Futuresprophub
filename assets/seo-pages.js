/* Futures Prop Compare — Shared Zero-Dependency SEO Page JS */
(function () {
  var toastTimer = null;

  function showToast(msg) {
    var el = document.getElementById('seo-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('show');
    }, 3000);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () {});
      return;
    }
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (_) {}
  }

  document.addEventListener('click', function (e) {
    var copyBtn = e.target.closest('[data-copy-code]');
    if (copyBtn) {
      var code = copyBtn.getAttribute('data-copy-code');
      var pct = copyBtn.getAttribute('data-copy-pct');
      if (code && code !== '—') {
        copyText(code);
        showToast('✓ Copied ' + code + (pct && Number(pct) > 0 ? ' (' + pct + '% OFF)' : ''));
      }
      return;
    }

    var ctaLink = e.target.closest('[data-cta-code]');
    if (ctaLink) {
      var c = ctaLink.getAttribute('data-cta-code');
      var firm = ctaLink.getAttribute('data-cta-firm') || 'firm';
      if (c && c !== '—') {
        copyText(c);
        showToast('✓ Copied ' + c + ' — opening ' + firm + '...');
      } else {
        showToast('Opening ' + firm + '...');
      }
    }
  });

  var yearEl = document.getElementById('footer-year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());
})();
