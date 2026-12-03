/*
 * Hostaka Legal pages — shared behaviour.
 *
 * The legal text is shipped as two static language panes (Arabic/English)
 * instead of hundreds of translation keys. That keeps the documents easy to
 * review, printable and indexable, while still following the app's existing
 * `hostaka_lang` preference. This file only handles presentation:
 *   - showing the matching language pane before/after i18n loads
 *   - updating page title/description/date
 *   - making the table of contents language-aware
 *   - highlighting the section currently in view
 */
(function () {
  'use strict';

  var PAGE_DATE = '2026-12-03';

  function getLang() {
    var saved = window.currentLang || localStorage.getItem('hostaka_lang');
    return saved === 'ar' ? 'ar' : 'en';
  }

  function setPressed(buttons, lang) {
    buttons.forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.getAttribute('data-set-lang') === lang));
    });
  }

  function updateMeta(main, lang) {
    var title = main && main.getAttribute('data-title-' + lang);
    if (title) document.title = title;

    var desc = main && main.getAttribute('data-desc-' + lang);
    if (desc) {
      var meta = document.querySelector('meta[name="description"]');
      if (meta) meta.setAttribute('content', desc);
    }

    var date = new Date(PAGE_DATE + 'T12:00:00Z');
    var dateText;
    try {
      dateText = date.toLocaleDateString(lang === 'ar' ? 'ar' : 'en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      });
    } catch (e) {
      dateText = lang === 'ar' ? '3 ديسمبر 2026' : 'December 3, 2026';
    }
    document.querySelectorAll('[data-legal-date]').forEach(function (el) {
      el.textContent = dateText;
    });
  }

  function updateTocLinks(lang) {
    document.querySelectorAll('.legal-toc a[data-section]').forEach(function (link) {
      var section = link.getAttribute('data-section');
      if (section) link.setAttribute('href', '#' + section + '-' + lang);
    });
  }

  function updateActiveToc(lang) {
    var headings = Array.prototype.slice.call(
      document.querySelectorAll('.legal-copy[data-legal-lang="' + lang + '"] h2[id]')
    );
    if (!headings.length) return;

    var marker = window.scrollY + 150;
    var active = headings[0];
    headings.forEach(function (heading) {
      var top = heading.getBoundingClientRect().top + window.scrollY;
      if (top <= marker) active = heading;
    });

    var activeSection = (active.id || '').replace(new RegExp('-' + lang + '$'), '');
    document.querySelectorAll('.legal-toc a[data-section]').forEach(function (link) {
      link.classList.toggle('is-active', link.getAttribute('data-section') === activeSection);
      if (link.getAttribute('data-section') === activeSection) {
        link.setAttribute('aria-current', 'location');
      } else {
        link.removeAttribute('aria-current');
      }
    });
  }

  function applyLang(lang) {
    var main = document.getElementById('legal-content');
    document.documentElement.setAttribute('data-legal-pane', lang);
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';

    setPressed(Array.prototype.slice.call(document.querySelectorAll('[data-set-lang]')), lang);
    updateMeta(main, lang);
    updateTocLinks(lang);

    // The CSS rules hide the opposite pane, but keep aria-hidden in sync too.
    document.querySelectorAll('.legal-copy[data-legal-lang]').forEach(function (pane) {
      pane.setAttribute('aria-hidden', String(pane.getAttribute('data-legal-lang') !== lang));
    });

    updateActiveToc(lang);
  }

  function closeMobileToc() {
    var details = document.querySelector('.legal-toc-mobile[open]');
    if (details) details.removeAttribute('open');
  }

  function bind() {
    var main = document.getElementById('legal-content');
    if (!main) return;

    var lang = getLang();
    applyLang(lang);

    document.querySelectorAll('[data-set-lang]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var next = btn.getAttribute('data-set-lang');
        if (next !== 'ar' && next !== 'en') return;
        if (window.setHostakaLang) {
          window.setHostakaLang(next);
          applyLang(next);
        } else {
          localStorage.setItem('hostaka_lang', next);
          window.currentLang = next;
          applyLang(next);
        }
      });
    });

    document.addEventListener('hostaka:langchange', function (event) {
      var next = event && event.detail && event.detail.lang;
      if (next === 'ar' || next === 'en') applyLang(next);
    });

    document.querySelectorAll('.legal-toc a[data-section]').forEach(function (link) {
      link.addEventListener('click', closeMobileToc);
    });

    var ticking = false;
    window.addEventListener('scroll', function () {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(function () {
        updateActiveToc(getLang());
        ticking = false;
      });
    }, { passive: true });

    window.addEventListener('resize', function () {
      updateActiveToc(getLang());
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
