/* Quiz days: a class quiz opens only on that class's quiz day (all day, Taiwan time) and is closed
 * before and after it. The questions and audio stay hidden until the date has been checked.
 *
 * The date comes from the web server's clock (the Date header of a small request to this site),
 * so changing the clock on the student's device does not open a quiz. If the server cannot be
 * reached, the device clock is used.
 *
 * The class is the ?c=<class> in the link; with no ?c, the page's own class (DEFAULT_CLASS below).
 * A class with no date for the page is closed.
 *
 * Teacher preview: open any quiz once with ?preview=<passphrase> added to the link. That device can
 * then open every quiz on any day; ?preview=off ends it. Only a SHA-256 hash of the passphrase is
 * kept here.
 *
 * Review mode: a quiz page opened with ?review from the My quiz answers page, carrying a student's
 * own submitted attempt for that page, opens on any day (see exam-mode.js).
 *
 * This is a deterrent, not a lock: the page source and the audio file are public on GitHub.
 *
 * Load in <head>, before the page's other scripts. To add quizzes, list them in DAYS below.
 */
(function () {
  'use strict';
  var WEEK14 = { '84202': '2026-12-08', '44201': '2026-12-09', '19203': '2026-12-11' };
  // Pages (from the site root, without .html) -> { class: 'YYYY-MM-DD' }.
  var DAYS = {
    '/84202/reading-quiz-14':     WEEK14,
    '/44201/listening-quiz-14-1': WEEK14,
    '/44201/listening-quiz-14-2': WEEK14
  };
  var DEFAULT_CLASS = { '/84202/': '84202', '/44201/': '44201', '/19203/': '19203' };
  var PREVIEW_HASH = 'b7acf5d3a9871e6aa1c10a13e1e444ecbb9d07d94b09929f096b23228375bf93';
  var TZ_MS = 8 * 3600 * 1000;   // Taiwan, UTC+8, no daylight saving

  var path = location.pathname.replace(/\.html$/, '').replace(/\/+$/, '');
  var days = DAYS[path];
  if (!days) return;
  var params = new URLSearchParams(location.search);
  // Review mode (?review, see exam-mode.js): a student's own submitted attempt, opened from the
  // My quiz answers page with its record for this page, opens on any day.
  if (params.has('review')) {
    try {
      var rv = JSON.parse(sessionStorage.getItem('exam:review') || 'null');
      if (rv && rv.answers && String(rv.page || '').replace(/\.html$/, '').replace(/\/+$/, '') === path) return;
    } catch (e) {}
  }
  var cls = params.get('c') || DEFAULT_CLASS[path.slice(0, path.lastIndexOf('/') + 1)] || '';
  var day = days[cls] || '';

  var root = document.documentElement;
  root.classList.add('qd-wait');
  var css = document.createElement('style');
  css.textContent =
    'html.qd-wait body{visibility:hidden}' +
    '.qd-box{max-width:560px;margin:12vh auto;padding:28px 30px;background:var(--card,#fff);color:var(--ink,#111);' +
    'border:1px solid var(--rule,#ddd);border-radius:12px;font:17px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}' +
    '.qd-box h1{margin:0 0 12px;font-size:26px;font-weight:650}.qd-box p{margin:0 0 12px}' +
    '.qd-box a{color:var(--accent,#6b1723);font-weight:600}';
  document.head.appendChild(css);

  function sha256(s) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)).then(function (b) {
      return Array.prototype.map.call(new Uint8Array(b), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    });
  }
  function isPreview() {
    var p = params.get('preview');
    try {
      if (p === 'off') { localStorage.removeItem('quiz-preview'); return Promise.resolve(false); }
      if (p) localStorage.setItem('quiz-preview', p);
      if (params.has('preview')) {   // keep the passphrase out of the address bar
        var q = location.search.replace(/([?&])preview=[^&]*&?/, '$1').replace(/[?&]$/, '');
        history.replaceState(history.state, '', location.pathname + q + location.hash);
      }
      p = localStorage.getItem('quiz-preview');
    } catch (e) {}
    if (!p || !window.crypto || !crypto.subtle) return Promise.resolve(false);
    return sha256(p).then(function (h) { return h === PREVIEW_HASH; }, function () { return false; });
  }

  // The current time from the server's Date header; the device clock if there is no answer in 5 s.
  function now() {
    return new Promise(function (done) {
      var t = setTimeout(function () { done(Date.now()); }, 5000);
      fetch(location.pathname + '?qd=' + Date.now(), { method: 'HEAD', cache: 'no-store' }).then(function (r) {
        var d = Date.parse(r.headers.get('Date') || '');
        clearTimeout(t); done(isNaN(d) ? Date.now() : d);
      }, function () { clearTimeout(t); done(Date.now()); });
    });
  }

  function nice(ymd) {
    var p = ymd.split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    var wd = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()];
    var mo = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
              'October', 'November', 'December'][d.getUTCMonth()];
    return wd + ', ' + d.getUTCDate() + ' ' + mo + ' ' + p[0];
  }

  function shut(title, text) {
    var go = function () {
      [].forEach.call(document.querySelectorAll('audio,video'), function (a) { try { a.pause(); a.removeAttribute('src'); a.load(); } catch (e) {} });
      var back = cls ? (path.indexOf('/' + cls + '/') === 0 ? './' : '../' + cls + '/') : '../';
      document.title = title;
      document.body.innerHTML = '<div class="qd-box" role="alert"><h1>' + title + '</h1><p>' + text + '</p>' +
        '<p><a href="' + back + '">&larr; Back to the class page</a></p></div>';
      root.classList.remove('qd-wait');
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  }

  Promise.all([isPreview(), now()]).then(function (r) {
    var today = new Date(r[1] + TZ_MS).toISOString().slice(0, 10);
    if (r[0] || (day && today === day)) { root.classList.remove('qd-wait'); return; }
    var who = cls ? 'class ' + cls : 'your class';
    if (!day) shut('Quiz not available', 'This quiz is not set for ' + who + '. Please use the link on your class page.');
    else if (today < day) shut('Quiz not open yet', 'This quiz opens on <b>' + nice(day) + '</b> (Taiwan time), the day of the quiz for ' + who + '.');
    else shut('Quiz closed', 'This quiz was open only on <b>' + nice(day) + '</b> (Taiwan time), the day of the quiz for ' + who + '.');
  });
})();
