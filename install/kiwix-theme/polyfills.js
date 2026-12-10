// Project NOMAD: replacement for kiwix-serve's /skin/polyfills.js.
//
// kiwix-serve has no dark mode. Every page it serves (the library and the
// article viewer) loads /skin/polyfills.js from <head>, so NOMAD swaps that
// file in through KIWIX_SERVE_CUSTOMIZED_RESOURCES. This file keeps the
// original polyfill below and adds a dark theme that follows the system
// setting, with a button to switch it that is remembered per browser.

// --- Original kiwix-serve polyfill (unchanged) ---
// A few browsers do not support the use of String.prototype.replaceAll method.
// Hence we define it once we verify that it isn't supported. For documentation
// see https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/replaceAll
if (!String.prototype.replaceAll) {
    String.prototype.replaceAll = function (pattern, replacement) {
        // verify parameter: It must either be a string or a RegExp with a global flag.
        if (typeof pattern[Symbol.replace] === 'function') {
            // the pattern is a RegExp check for the presence of g flag.
            if (pattern.global) {
                return this.replace(pattern, replacement);
            } else {
                throw new TypeError('Global flag for regular expressions')
            }
        }
        // the pattern is not a RegExp, hence it must be a string.
        if (typeof pattern !== 'string') {
            throw new TypeError('pattern must either be a string or a RegExp with a global (g) flag.')
        }
        return this.replace(new RegExp(pattern, 'g'), replacement);
    }
}

// --- NOMAD dark theme ---
(function () {
  'use strict';
  // Runs in the library page and the viewer's top frame. ZIM articles never
  // load this file; the viewer injects ARTICLE_CSS into them instead.
  if (window.__nomadKiwixTheme) return;
  window.__nomadKiwixTheme = true;

  var STORAGE_KEY = 'nomad-kiwix-theme';
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  var memoryChoice = null; // used when localStorage is blocked

  function storedChoice() {
    if (memoryChoice) return memoryChoice;
    try {
      var v = window.localStorage.getItem(STORAGE_KEY);
      return v === 'dark' || v === 'light' ? v : null;
    } catch (e) {
      return null;
    }
  }

  function isDark() {
    var choice = storedChoice();
    if (choice) return choice === 'dark';
    return !!(media && media.matches);
  }

  // Styles for kiwix-serve's own pages: the library grid and the viewer bar.
  var CHROME_CSS = [
    'html.nomad-dark{color-scheme:dark;',
    '--nd-bg:#121212;--nd-surface:#1d1f21;--nd-surface2:#26292c;--nd-border:#3a3e42;',
    '--nd-text:#e4e6e8;--nd-muted:#a4a9ae}',
    'html.nomad-dark,html.nomad-dark body{background:var(--nd-bg)!important;color:var(--nd-text)}',
    'html.nomad-dark .kiwixNav,html.nomad-dark #kiwixtoolbar{background:var(--nd-surface)!important;border-color:var(--nd-border)!important}',
    'html.nomad-dark .kiwixHomeBody__results{color:var(--nd-text)}',
    'html.nomad-dark .kiwixNav__select,html.nomad-dark .kiwixNav__select::after{background:var(--nd-surface2);border-color:var(--nd-border)}',
    'html.nomad-dark .kiwixNav__kiwixFilter,html.nomad-dark .kiwixNav__kiwixFilter option{background:var(--nd-surface2)!important;color:var(--nd-text)!important}',
    'html.nomad-dark .kiwixButton{background-color:var(--nd-surface2);border-color:var(--nd-border)}',
    'html.nomad-dark .kiwixButtonHover:hover{background-color:#33373b}',
    'html.nomad-dark .tagFilterLabel,html.nomad-dark .tag__link{color:var(--nd-muted)}',
    'html.nomad-dark .book{border-color:var(--nd-border)}',
    'html.nomad-dark .book__wrapper{background-color:var(--nd-surface);border-color:var(--nd-border);color:var(--nd-text)}',
    'html.nomad-dark .book__header{color:#fff}',
    'html.nomad-dark .book__description,html.nomad-dark .modal-content a>div{color:var(--nd-muted)}',
    'html.nomad-dark .book__languageTag{background-color:var(--nd-surface2);color:var(--nd-text)}',
    'html.nomad-dark .fadeOut{background:linear-gradient(180deg,rgba(29,31,33,0) 0%,var(--nd-surface) 100%)}',
    'html.nomad-dark .noResults>a,html.nomad-dark a{color:#6cb6ff}',
    'html.nomad-dark .modal{background-color:var(--nd-surface);border-color:var(--nd-border);color:var(--nd-text)}',
    'html.nomad-dark .modal-heading{background-color:var(--nd-surface2);border-color:var(--nd-border)}',
    'html.nomad-dark .loader{background:rgba(18,18,18,.8)}',
    'html.nomad-dark #feedLogo,html.nomad-dark #uiLanguageSelectorButton{filter:invert(1) hue-rotate(180deg)}',
    // The search box draws its icon as a background image, so it is inverted as
    // a whole from light colors that come out dark.
    'html.nomad-dark .kiwixSearch{filter:invert(1);background-color:#d9d6d3;color:#1b1917;border-color:#c5c1bd}',
    'html.nomad-dark #kiwixtoolbar input[type="submit"],html.nomad-dark #kiwixtoolbar button{background-color:var(--nd-surface2)!important;border-color:var(--nd-border)!important;color:var(--nd-text)!important}',
    'html.nomad-dark #kiwixtoolbar #kiwixsearchform input[type="text"]{background-color:var(--nd-surface2)!important;border-color:var(--nd-border)!important;color:var(--nd-text)!important}',
    'html.nomad-dark .autoComplete_wrapper>ul{background:var(--nd-surface)!important;border-color:var(--nd-border)!important}',
    'html.nomad-dark .autoComplete_wrapper>ul>li{background:var(--nd-surface)!important;color:var(--nd-text)!important}',
    'html.nomad-dark .autoComplete_wrapper>ul>li:hover,html.nomad-dark .autoComplete_wrapper>ul>li[aria-selected="true"]{background:var(--nd-surface2)!important}',
    'html.nomad-dark #content_iframe{background:var(--nd-bg)!important}',
    '#nomad-theme-toggle{cursor:pointer;font-size:1.1em;line-height:1}',
    '.kiwixNav #nomad-theme-toggle{float:right;height:30px;margin:0 0 0 12px;background:none;border:0;padding:0 4px;color:inherit}',
  ].join('\n');

  // ZIM content is anything from Wikipedia to Stack Exchange to scanned books,
  // with no shared stylesheet to override, so articles without a dark theme of
  // their own are darkened by inverting the page and inverting photos, video and
  // other media back. Wikipedia's math images are black glyphs on a transparent
  // background, so they stay inverted and read as light text.
  var ARTICLE_CSS = [
    'html.nomad-invert{filter:invert(1) hue-rotate(180deg) brightness(.92);background:#fff!important}',
    'html.nomad-invert img:not(.mwe-math-fallback-image-inline):not(.mwe-math-fallback-image-display),',
    'html.nomad-invert picture,html.nomad-invert video,html.nomad-invert canvas,html.nomad-invert iframe,',
    'html.nomad-invert embed,html.nomad-invert object,html.nomad-invert svg image,',
    'html.nomad-invert [style*="background-image"]{filter:invert(1) hue-rotate(180deg)}',
    'html.nomad-invert picture img{filter:none!important}',
  ].join('\n');

  function addStyle(doc, id, css) {
    if (!doc || doc.getElementById(id)) return;
    var el = doc.createElement('style');
    el.id = id;
    el.textContent = css;
    (doc.head || doc.documentElement).appendChild(el);
  }

  function contentDoc() {
    var frame = document.getElementById('content_iframe');
    if (!frame) return null;
    try {
      return frame.contentDocument; // same origin: articles are served from /content/
    } catch (e) {
      return null;
    }
  }

  // True when the page paints a dark background by itself. Recent Wikipedia
  // ZIMs have their own night mode that follows prefers-color-scheme, and
  // inverting those would turn them light again.
  function paintsDark(doc) {
    var els = [doc.body, doc.documentElement];
    for (var i = 0; i < els.length; i++) {
      if (!els[i]) continue;
      var m = getComputedStyle(els[i]).backgroundColor.match(/[\d.]+/g);
      if (!m || (m.length > 3 && +m[3] === 0)) continue; // transparent
      var lum = (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) / 255;
      return lum < 0.4;
    }
    return false; // no background set: the browser default is white
  }

  // Inverts the article when its own colors don't match the chosen theme: a
  // light page in dark mode, or a page that went dark by itself because the OS
  // is dark while the reader picked light mode here.
  function applyToArticle() {
    var frame = document.getElementById('content_iframe');
    var doc = contentDoc();
    if (!frame || !doc || !doc.documentElement) return;
    // Browsers that support it pass this to the article's prefers-color-scheme.
    frame.style.colorScheme = isDark() ? 'dark' : 'light';
    addStyle(doc, 'nomad-kiwix-article-theme', ARTICLE_CSS);
    var html = doc.documentElement;
    // Let the content restyle for the new color-scheme before measuring it.
    // The invert filter doesn't change the computed background, so the class
    // can stay on meanwhile and re-running this never flashes.
    requestAnimationFrame(function () {
      var dark = isDark();
      var pageDark = paintsDark(doc);
      var invert = dark ? !pageDark : pageDark && !!(media && media.matches);
      html.classList.toggle('nomad-invert', invert);
    });
  }

  function updateButton() {
    var btn = document.getElementById('nomad-theme-toggle');
    if (!btn) return;
    var dark = isDark();
    btn.textContent = dark ? '☀️' : '🌙';
    btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    btn.setAttribute('aria-label', btn.title);
  }

  function apply() {
    root.classList.toggle('nomad-dark', isDark());
    applyToArticle();
    updateButton();
  }

  function toggle() {
    var next = isDark() ? 'light' : 'dark';
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch (e) {
      memoryChoice = next; // storage blocked: remember for this page view only
    }
    apply();
  }

  function addButton() {
    if (document.getElementById('nomad-theme-toggle')) return;
    var btn = document.createElement('button');
    btn.id = 'nomad-theme-toggle';
    btn.type = 'button';
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      toggle();
    });

    var viewerButtons = document.querySelector('#kiwixtoolbar .kiwix_button_cont');
    var nav = document.querySelector('.kiwixNav');
    if (viewerButtons) {
      // Same markup as the viewer's other buttons: <a><button>…</button></a>.
      var a = document.createElement('a');
      a.appendChild(btn);
      viewerButtons.appendChild(a);
    } else if (nav) {
      var lang = document.getElementById('uiLanguageSelectorButton');
      var anchor = lang && lang.parentNode && lang.parentNode.parentNode === nav ? lang.parentNode : null;
      nav.insertBefore(btn, anchor ? anchor.nextSibling : nav.firstChild);
    } else {
      return;
    }
    updateButton();
  }

  // Runs from <head>: set the class now so the page never flashes white.
  addStyle(document, 'nomad-kiwix-theme', CHROME_CSS);
  root.classList.toggle('nomad-dark', isDark());

  // The frame's load event waits for every image, so on slow hardware a light
  // article would show white for a while before it is inverted. Instead, catch
  // each new article document as it appears and theme it once it is parsed.
  var hookedDoc = null;
  function hookArticle() {
    var doc = contentDoc();
    if (!doc || doc === hookedDoc || doc.URL === 'about:blank') return false;
    hookedDoc = doc;
    if (doc.readyState === 'loading') {
      doc.addEventListener('DOMContentLoaded', applyToArticle);
    } else {
      applyToArticle();
    }
    // Watch for the next navigation from the moment this article starts to go.
    try {
      doc.defaultView.addEventListener('pagehide', watchForArticle);
    } catch (e) {}
    return true;
  }

  // Polls each frame until the next article's document replaces the old one.
  var watching = false;
  function watchForArticle() {
    if (watching) return;
    watching = true;
    var deadline = Date.now() + 30000;
    (function poll() {
      if (hookArticle() || Date.now() > deadline) {
        watching = false;
        return;
      }
      requestAnimationFrame(poll);
    })();
  }

  document.addEventListener('DOMContentLoaded', function () {
    addButton();
    var frame = document.getElementById('content_iframe');
    if (frame) {
      // Fallback for navigations the watcher missed; a no-op for hooked pages.
      frame.addEventListener('load', function () {
        if (!hookArticle()) applyToArticle();
      });
      watchForArticle();
    }
    apply();
  });

  if (media) {
    var onSystemChange = function () {
      if (!storedChoice()) apply();
    };
    if (media.addEventListener) media.addEventListener('change', onSystemChange);
    else if (media.addListener) media.addListener(onSystemChange);
  }

  // Another tab switched the theme.
  window.addEventListener('storage', function (e) {
    if (e.key === STORAGE_KEY) apply();
  });
})();
