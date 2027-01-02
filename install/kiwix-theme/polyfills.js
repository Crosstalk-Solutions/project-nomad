// Project NOMAD: replacement for kiwix-serve's /skin/polyfills.js.
//
// kiwix-serve has no dark mode. Every page it serves (the library and the
// article viewer) loads /skin/polyfills.js from <head>, so NOMAD swaps that
// file in through KIWIX_SERVE_CUSTOMIZED_RESOURCES. This file keeps the
// original polyfill below and adds a dark theme that follows the system
// setting, with a button to switch it that is remembered per browser.
// It also adds a checkbox to the library that hides the smaller versions of a
// title when a fuller one is installed.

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

// --- NOMAD: one card per title in the library ---
// Kiwix publishes many titles in several versions: with pictures, without, and
// shortened. The library shows a card for each, and the cards look the same.
// This adds a checkbox that leaves only the fullest version of every title.
//
// Kiwix's index.js asks the catalog for one batch of cards at a time. With the
// checkbox on, those requests are answered from the whole filtered list minus
// the smaller versions, so the book count, filters, sorting and loading more on
// scroll keep working as Kiwix wrote them. Anything unexpected in a request or
// an answer goes to Kiwix unchanged, without the checkbox.
(function () {
  'use strict';
  if (window.__nomadKiwixVersions) return;
  window.__nomadKiwixVersions = true;

  var STORAGE_KEY = 'nomad-kiwix-hide-versions';
  var CONTROL_ID = 'nomad-hide-versions';

  // Fullest first. A book without a flavour is usually complete, but full and
  // maxi say so.
  var FLAVOURS = ['full', 'maxi', '', 'nopic', 'mini'];
  var LABELS = ['Full', 'Full', 'Full', 'No pictures', 'Compact'];

  // <title>[_<flavour>][_<YYYY-MM>[letter]], e.g. wikipedia_en_all_maxi_2026-12
  var FILE_NAME = /^(.*?)(?:_(full|maxi|nopic|mini))?(?:_(\d{4}-\d{2})([a-z]?))?$/;
  // The request index.js makes for a batch of cards.
  var BATCH_URL = /^([^?#]*\/catalog\/v2\/entries\?)start=(\d+)&count=([1-9]\d*)((?:&[^#]*)?)$/;

  var CSS = [
    '.nomad-hide-versions{display:flex;align-items:center;gap:8px;min-height:30px;cursor:pointer;',
    'font-family:roboto,sans-serif;font-size:1.3rem;color:#333}',
    '.nomad-hide-versions input{flex:none;width:16px;height:16px;margin:0;cursor:pointer}',
    '@media screen and (min-width:1101px){.kiwixNav__filters.nomad-has-versions{grid-template-columns:231px 231px auto}}',
    '@media screen and (min-width:591px) and (max-width:1100px){.nomad-hide-versions{grid-column:span 2}}',
    '.nomad-version{flex:none;align-self:center;margin:0 auto 0 8px;padding:3px 7px;border-radius:5px;',
    'background:#e1e5e9;color:#333;font-family:roboto,sans-serif;font-size:1.1rem;white-space:nowrap}',
    'html.nomad-dark .nomad-hide-versions{color:var(--nd-text)}',
    'html.nomad-dark .nomad-version{background:var(--nd-surface2);color:var(--nd-text)}',
  ].join('\n');

  var kiwixFetch = window.fetch;
  var memoryChoice = null; // used when localStorage is blocked

  function isHiding() {
    if (memoryChoice) return memoryChoice === 'on';
    try {
      return window.localStorage.getItem(STORAGE_KEY) !== 'off';
    } catch (e) {
      return true;
    }
  }

  function setHiding(on) {
    var next = on ? 'on' : 'off';
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
      memoryChoice = null;
    } catch (e) {
      memoryChoice = next; // storage blocked: remember for this page view only
    }
  }

  // --- Reading the catalog feed ---
  // Entries are cut out as text and handed on untouched, so a card is built from
  // exactly what Kiwix sent.

  function field(xml, name) {
    var m = new RegExp('<' + name + '>([^<]*)</' + name + '>').exec(xml);
    return m ? m[1].trim() : '';
  }

  function readEntry(xml) {
    // The author and publisher have a <name> of their own.
    var own = xml.replace(/<(author|publisher)>[\s\S]*?<\/\1>/g, '');
    var id = field(own, 'id');
    if (!id) throw new Error('catalog entry without an id');
    var link = (own.match(/<link\b[^>]*>/g) || []).filter(function (tag) {
      return /\stype="text\/html"/.test(tag);
    })[0];
    var href = /\shref="([^"]*)"/.exec(link || '');
    var file = href ? href[1].replace(/^.*\//, '') : '';
    var parts = FILE_NAME.exec(file) || [];
    var date = field(own, 'updated');
    // The flavour is often missing, and sometimes written "_maxi".
    var flavour = field(own, 'flavour').toLowerCase().replace(/^_+/, '') || parts[2] || '';
    var rank = FLAVOURS.indexOf(flavour);
    return {
      xml: xml,
      id: id,
      file: file,
      rank: rank,
      // A flavour not listed above can't be ranked, so it counts as its own title.
      title: JSON.stringify([
        field(own, 'name').toLowerCase() || parts[1] || id,
        field(own, 'language'),
        rank < 0 ? flavour : '',
      ]),
      // Sorts as text. The letter tells apart two editions made in the same month.
      edition: (parts[3] || date.slice(0, 7) || '0000-00') + (parts[4] || ' ') + date,
    };
  }

  // Splits a complete feed into its entries and the text around them.
  function readFeed(text) {
    var entries = (text.match(/<entry>[\s\S]*?<\/entry>/g) || []).map(readEntry);
    var total = /<totalResults>(\d+)<\/totalResults>/.exec(text);
    if (!total || +total[1] !== entries.length) throw new Error('unexpected catalog feed');
    var start = text.indexOf('<entry>');
    return {
      head: entries.length ? text.slice(0, start) : text,
      tail: entries.length ? text.slice(text.lastIndexOf('</entry>') + 8) : '',
      entries: entries,
    };
  }

  function isFuller(a, b) {
    if (a.rank !== b.rank) return a.rank < b.rank;
    if (a.edition !== b.edition) return a.edition > b.edition;
    return a.file < b.file;
  }

  function byTitle(entries) {
    var titles = new Map();
    entries.forEach(function (entry) {
      var t = titles.get(entry.title);
      if (!t) titles.set(entry.title, { best: entry, count: 1 });
      else {
        t.count++;
        if (isFuller(entry, t.best)) t.best = entry;
      }
    });
    return titles;
  }

  function keepFullest(feed) {
    var titles = byTitle(feed.entries);
    feed.entries = feed.entries.filter(function (entry) {
      return titles.get(entry.title).best === entry;
    });
    return feed;
  }

  // Everything that matches `query`, in Kiwix's order.
  function loadFeed(base, query) {
    return kiwixFetch.call(window, base + 'start=0&count=-1' + query)
      .then(function (resp) {
        if (!resp.ok) throw new Error('catalog answered ' + resp.status);
        return resp.text();
      })
      .then(readFeed);
  }

  function batch(feed, start, count) {
    var head = feed.head.replace(
      /<totalResults>\d+</,
      '<totalResults>' + feed.entries.length + '<'
    );
    var cards = feed.entries.slice(start, start + count).map(function (entry) {
      return entry.xml;
    });
    return new Response(head + cards.join('\n') + feed.tail, {
      status: 200,
      headers: { 'Content-Type': 'application/atom+xml; charset=utf-8' },
    });
  }

  // --- Answering index.js ---

  var list = null; // the hidden-versions list index.js is paging through
  var latest = 0; // number of the newest list; older answers are dropped

  function answer(input, init) {
    var m = typeof input === 'string' && !init ? BATCH_URL.exec(input) : null;
    if (!m) return kiwixFetch.apply(window, arguments);

    var base = m[1];
    var start = +m[2];
    var query = m[4];
    var pass = function () {
      return kiwixFetch.call(window, input);
    };

    if (start === 0) {
      latest++;
      list = isHiding() ? { query: query, feed: loadFeed(base, query).then(keepFullest) } : null;
      if (!list) loadLabels(base);
    }
    var mine = list && list.query === query ? list : null;
    var result = !mine
      ? pass()
      : mine.feed.then(
          function (feed) {
            showControl(true);
            return batch(feed, start, +m[3]);
          },
          function () {
            if (list === mine) {
              list = null; // the next batches come from Kiwix too
              showControl(false);
            }
            return pass();
          }
        );

    // index.js adds every answer to the cards on the page, so one that arrives
    // after the filters or the checkbox changed would mix two lists.
    var number = latest;
    var current = function (settle) {
      return function (value) {
        return number === latest ? settle(value) : new Promise(function () {});
      };
    };
    return result.then(
      current(function (resp) { return resp; }),
      current(function (err) { throw err; })
    );
  }

  // --- Labels, shown while every version has its own card ---

  var labels = null; // entry id -> label, for titles with more than one version
  var labelsLoading = false;

  // Uses the whole library, so a filter that matches one version still labels it.
  function loadLabels(base) {
    if (labels) return showControl(true);
    if (labelsLoading) return;
    labelsLoading = true;
    loadFeed(base, '').then(
      function (feed) {
        var titles = byTitle(feed.entries);
        labels = new Map();
        feed.entries.forEach(function (entry) {
          if (entry.rank >= 0 && titles.get(entry.title).count > 1) {
            labels.set(entry.id, LABELS[entry.rank]);
          }
        });
        labelsLoading = false;
        showControl(true);
        updateLabels();
      },
      function () {
        labelsLoading = false;
        if (!isHiding()) showControl(false);
      }
    );
  }

  function updateLabels() {
    var show = labels && !isHiding();
    document.querySelectorAll('.book__list .book').forEach(function (card) {
      var label = card.querySelector('.nomad-version');
      var text = show ? labels.get(card.getAttribute('data-id')) : undefined;
      if (!text) {
        if (label) label.remove();
        return;
      }
      var language = card.querySelector('.book__meta .book__languageTag');
      if (label || !language) return;
      label = document.createElement('span');
      label.className = 'nomad-version';
      label.textContent = text;
      language.insertAdjacentElement('afterend', label);
    });
  }

  // --- The checkbox ---

  // Shown once the catalog was read as expected, so it is never there without effect.
  function showControl(show) {
    var box = document.getElementById(CONTROL_ID);
    var filters = document.querySelector('.kiwixNav__filters');
    if (!show) {
      if (box) box.parentNode.remove();
      filters.classList.remove('nomad-has-versions');
      return;
    }
    if (box) return;
    var label = document.createElement('label');
    label.className = 'nomad-hide-versions';
    box = document.createElement('input');
    box.type = 'checkbox';
    box.id = CONTROL_ID;
    box.checked = isHiding();
    box.addEventListener('change', function () {
      setHiding(box.checked);
      updateLabels();
      // index.js reloads the cards for the current filters on this event.
      window.dispatchEvent(new Event('hashchange'));
    });
    var text = document.createElement('span');
    text.textContent = 'Hide versions already included in a bigger one';
    label.appendChild(box);
    label.appendChild(text);
    filters.appendChild(label);
    filters.classList.add('nomad-has-versions');
  }

  // index.js loads its first cards on window.onload, after this.
  document.addEventListener('DOMContentLoaded', function () {
    var books = document.querySelector('.kiwixHomeBody .book__list');
    if (
      !books ||
      !document.querySelector('.kiwixNav__filters #languageFilter') ||
      !document.querySelector('.kiwixNav__filters #categoryFilter') ||
      !kiwixFetch || !window.Response || !window.MutationObserver
    ) {
      return; // the article viewer, or a library page this was not written for
    }
    var style = document.createElement('style');
    style.id = 'nomad-kiwix-versions';
    style.textContent = CSS;
    document.head.appendChild(style);
    new MutationObserver(updateLabels).observe(books, { childList: true });
    window.fetch = answer;
  });
})();
