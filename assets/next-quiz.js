/* "Go on to the next one?" for the reading and listening quiz pages.
 *
 * When a student submits a passage or quiz that has a next one, a box asks whether to start it now.
 *  - Practice tests (89154/reading-test-*.html, opened with no ?c or with ?c=fju): Passage 1 -> 2 -> 3
 *    on the same page. "Yes" opens the next passage and starts its timer.
 *  - Class quizzes (?c=<class>&exam): the sets in SETS below, one page after another.
 *    "Yes" waits for the result to reach the Sheet, then opens the next quiz in the same tab with the
 *    same class and exam settings. The student's name and number are filled in there, once.
 * "Not now" shows the result as usual, with a button to go on later.
 *
 * Load after exam-mode.js. To add a set, list its pages in order under the class number.
 */
(function () {
  'use strict';
  var params;
  try { params = new URLSearchParams(location.search); } catch (e) { return; }
  if (params.has('review')) return;   // a recorded attempt shown again (exam-mode.js): nothing to go on to
  var CLASS = params.get('c') || '';
  var EXAM = params.has('exam');

  // Quizzes taken one after another in class, by class number. Paths are from the site root.
  var SETS = {
    '44201': [
      [ { path: '/84202/reading-quiz-12.html',   name: 'the reading quiz' },
        { path: '/44201/listening-quiz-13b.html', name: 'Listening quiz 1: Dead Giveaway' },
        { path: '/44201/listening-quiz-13.html',  name: 'Listening quiz 2: Let Sleeping Dogs Lie' } ],
      [ { path: '/84202/reading-quiz-14.html',    name: 'the reading quiz' },
        { path: '/44201/listening-quiz-14-1.html', name: 'Listening quiz 1: Pull the Plug' },
        { path: '/44201/listening-quiz-14-2.html', name: 'Listening quiz 2: Paying Lip Service' } ]
    ],
    '19203': [
      [ { path: '/19203/reading-quiz-13.html',    name: 'the reading quiz' },
        { path: '/19203/listening-quiz-13-1.html', name: 'Listening quiz 1: Dead Giveaway' },
        { path: '/19203/listening-quiz-13-2.html', name: 'Listening quiz 2: Let Sleeping Dogs Lie' } ],
      [ { path: '/84202/reading-quiz-14.html',    name: 'the reading quiz' },
        { path: '/44201/listening-quiz-14-1.html', name: 'Listening quiz 1: Pull the Plug' },
        { path: '/44201/listening-quiz-14-2.html', name: 'Listening quiz 2: Paying Lip Service' } ]
    ],
    '84202': [
      [ { path: '/84202/reading-quiz-13.html',   name: 'the reading quiz' },
        { path: '/44201/listening-quiz-13b.html', name: 'Listening quiz 1: Dead Giveaway' },
        { path: '/44201/listening-quiz-13.html',  name: 'Listening quiz 2: Let Sleeping Dogs Lie' } ],
      [ { path: '/84202/reading-quiz-14.html',    name: 'the reading quiz' },
        { path: '/44201/listening-quiz-14-1.html', name: 'Listening quiz 1: Pull the Plug' },
        { path: '/44201/listening-quiz-14-2.html', name: 'Listening quiz 2: Paying Lip Service' } ]
    ]
  };
  // Classes that are given all the passages of a practice test.
  var ALL_PASSAGES = { '': true, 'fju': true };

  function norm(p) { return String(p).replace(/\.html$/, '').replace(/\/+$/, ''); }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function nextFor(psg) {
    var all = [].slice.call(document.querySelectorAll('.psg'));
    if (!EXAM && ALL_PASSAGES[CLASS] && all.length > 1) {
      var i = all.indexOf(psg), n = all[i + 1];
      if (i < 0 || !n) return null;
      var pn = n.querySelector('.pn');
      return { same: n, name: pn ? pn.textContent.trim() : 'the next passage' };
    }
    var here = norm(location.pathname), sets = SETS[CLASS] || [];
    for (var s = 0; s < sets.length; s++) {
      for (var j = 0; j < sets[s].length - 1; j++) {
        if (norm(sets[s][j].path) !== here) continue;
        // Skip a quiz this device has already submitted: exam mode would only show "Already submitted".
        for (var k = j + 1; k < sets[s].length; k++) {
          var nx = sets[s][k];
          if (EXAM && submittedHere(nx.path)) continue;
          var q = 'c=' + encodeURIComponent(CLASS);
          if (EXAM) q += '&exam' + (params.get('exam') ? '=' + encodeURIComponent(params.get('exam')) : '');
          return { href: nx.path + '?' + q + '#passage-1', path: nx.path, name: nx.name };
        }
        return null;
      }
    }
    return null;
  }

  // Same record and same 2-hour expiry as exam-mode.js.
  function submittedHere(path) {
    try {
      var st = JSON.parse(localStorage.getItem('exam:' + CLASS + ':' + path + '#passage-1'));
      if (!st || !st.done) return false;
      var t = st.finishedAt || st.startedAt || 0;
      (st.events || []).forEach(function (e) { t = Math.max(t, e.at + (e.ms || 0)); });
      return Date.now() - t < 2 * 3600 * 1000;
    } catch (e) { return false; }
  }

  var css = document.createElement('style');
  css.textContent =
    '.nq-veil{position:fixed;inset:0;z-index:110;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:20px;overflow:auto}' +
    '.nq-card{max-width:520px;width:100%;background:var(--card,#fff);color:var(--ink,#111);border:1px solid var(--rule,#ddd);border-radius:12px;padding:26px 28px;box-shadow:0 10px 40px rgba(0,0,0,.25)}' +
    '.nq-card h2{margin:0 0 10px;font-size:24px;font-weight:650}' +
    '.nq-card p{margin:0 0 14px;font-size:17px;line-height:1.55;color:var(--mute,#444)}' +
    '.nq-card b{color:var(--ink,#111)}' +
    '.nq-card .nq-score b{color:var(--accent,#6b1723);font-size:24px}' +
    '.nq-btns{display:flex;flex-wrap:wrap;gap:10px;margin-top:4px}' +
    '.nq-card button,.nq-go{font:inherit;font-size:17px;font-weight:650;padding:11px 22px;border-radius:8px;border:0;background:var(--accent,#6b1723);color:#fff;cursor:pointer}' +
    '.nq-card button.nq-alt{background:transparent;color:var(--ink,#111);border:1.5px solid var(--rule,#ddd)}' +
    '.nq-card button:disabled{opacity:.6;cursor:default}' +
    '.nq-go{display:inline-block;margin-top:12px;font-size:16px;padding:9px 18px}' +
    '@media (prefers-color-scheme: dark){.nq-card button:not(.nq-alt),.nq-go{color:#141414}}';
  document.head.appendChild(css);

  var veil = null;
  function close() { if (veil) { veil.remove(); veil = null; } }

  function go(nx, btn) {
    if (nx.same) {
      close();
      var cur = document.querySelector('.psg[open]');
      if (cur && cur !== nx.same) cur.open = false;
      nx.same.open = true;
      try { history.replaceState(null, '', '#' + nx.same.id); } catch (e) {}
      try { nx.same.scrollIntoView({ block: 'start' }); } catch (e) { nx.same.scrollIntoView(); }
      var t = nx.same.querySelector('.timer');
      if (t && /Start/.test(t.textContent)) t.click();
      return;
    }
    var xm = window.examMode;
    if (xm && xm.who()) {
      try { sessionStorage.setItem('exam:handoff', JSON.stringify({ name: xm.who().name, id: xm.who().id, to: norm(nx.path), at: Date.now() })); } catch (e) {}
    }
    // Let the result reach the Sheet first (at most a few seconds); anything unsent still goes on the way out.
    if (btn) { btn.disabled = true; btn.textContent = 'Saving your result…'; }
    var until = Date.now() + 4000;
    (function wait() {
      if (xm && xm.pending() && Date.now() < until) { setTimeout(wait, 200); return; }
      location.href = nx.href;
    })();
  }

  function addLater(psg, nx) {
    var sum = psg.querySelector('.sum');
    if (!sum) return;
    var old = psg.querySelector('.nq-go');
    if (old) old.remove();
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'nq-go';
    b.textContent = 'Go on to ' + nx.name + ' →';
    b.addEventListener('click', function () { go(nx, b); });
    sum.insertAdjacentElement('afterend', b);
  }

  function offer(psg) {
    var nx = nextFor(psg);
    if (!nx || veil) return;
    addLater(psg, nx);
    var sc = (psg.querySelector('.score b') || {}).textContent || '';
    var pn = psg.querySelector('.pn');
    var what = nx.same && pn ? pn.textContent.trim() : 'Quiz';
    veil = document.createElement('div');
    veil.className = 'nq-veil';
    veil.innerHTML = '<div class="nq-card" role="dialog" aria-modal="true" aria-labelledby="nq-h">' +
      '<h2 id="nq-h">' + esc(what) + ' submitted</h2>' +
      (/\d/.test(sc) ? '<p class="nq-score">Your score: <b>' + esc(sc) + '</b></p>' : '') +
      '<p>Do you want to go on to <b>' + esc(nx.name) + '</b> now?</p>' +
      '<div class="nq-btns"><button type="button" class="nq-yes">Yes, start now</button>' +
      '<button type="button" class="nq-alt">Not now, see my result</button></div></div>';
    document.body.appendChild(veil);
    var yes = veil.querySelector('.nq-yes');
    yes.addEventListener('click', function () { go(nx, yes); });
    veil.querySelector('.nq-alt').addEventListener('click', function () {
      close();
      var s = psg.querySelector('.sum');
      if (s) { try { s.scrollIntoView({ block: 'start' }); } catch (e) { s.scrollIntoView(); } }
    });
    veil.addEventListener('keydown', function (e) { if (e.key === 'Escape') veil.querySelector('.nq-alt').click(); });
    yes.focus();
  }

  // Wait until the student is back on the page and no exam-mode notice is open, then ask.
  function whenFree(fn) {
    var until = Date.now() + 30 * 60 * 1000;
    (function check() {
      if (Date.now() > until) return;
      if (document.querySelector('.xm-veil') || document.visibilityState !== 'visible') { setTimeout(check, 300); return; }
      fn();
    })();
  }

  // A passage counts as submitted once its Submit button is hidden (a cancelled submit leaves it showing).
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('.submit');
    var psg = b && b.closest('.psg');
    if (!psg) return;
    setTimeout(function () { if (b.hidden) whenFree(function () { offer(psg); }); }, 80);
  }, true);
})();
