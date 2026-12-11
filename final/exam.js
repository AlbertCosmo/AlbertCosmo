/* Final exam: the student page (final/index.html).
 *
 * Steps: student number -> headset check -> PIN -> check details -> the exam -> submit -> score.
 * Reading and listening are sections of the same page, shown as tabs; students move between them freely.
 *
 * The server (final-exam.gs, address in config.js) gives each student one of the versions at random, keeps
 * the clock, and keeps the answers, which this page sends every 15 seconds. So the teacher can pause a student
 * from the teacher page, and the student can carry on from another computer: student number, headset, PIN,
 * and the same answers and time left come back.
 *
 * The papers are encrypted (see tools/build.mjs). The server sends the key to the student's own version only,
 * after the PIN. The answers are never sent to this page: the server marks them.
 *
 * As in the quiz exam mode (89154/exam-mode.js): full screen, leaving the page is recorded (and after the number
 * set in the Sheet, the exam is submitted), copy, paste and printing are blocked (../assets/no-copy.js).
 */
(function () {
  'use strict';

  var CFG = window.FINAL_CONFIG || {};
  var API = CFG.api || '';
  var params = new URLSearchParams(location.search);
  var LINK_CLASS = (params.get('c') || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 20);
  var SYNC_MS = CFG.syncMs || 15000, PAUSED_SYNC_MS = 4000, WAIT_MS = 6000;

  var GUIDES = {
    TF: '<p class="gh">TRUE or FALSE?</p><dl class="tfdef"><dt><span class="tg t">TRUE</span></dt><dd>The text <b>says the same thing</b>, maybe with different words.</dd><dt><span class="tg f">FALSE</span></dt><dd>The text <b>says something different</b>.</dd></dl><p class="gtip"><b>Tip:</b> small words like <i>only, all, never, always</i> often make a sentence FALSE.</p>',
    TFNG: '<p class="gh">TRUE, FALSE or NOT GIVEN?</p><dl class="tfdef"><dt><span class="tg t">TRUE</span></dt><dd>The text <b>says the same thing</b> as the statement, usually in different words.</dd><dt><span class="tg f">FALSE</span></dt><dd>The text <b>says the opposite</b>. The statement and the text cannot both be right.</dd><dt><span class="tg n">NOT GIVEN</span></dt><dd>The text <b>does not say</b>. There is not enough information to decide.</dd></dl><p class="gtip"><b>Use only the text.</b> A statement that is true in real life is still NOT GIVEN if the text does not say it.</p>',
    YNG: '<p class="gh">YES, NO or NOT GIVEN?</p><dl class="tfdef"><dt><span class="tg t">YES</span></dt><dd>The statement <b>agrees with the writer&rsquo;s view</b> or claim.</dd><dt><span class="tg f">NO</span></dt><dd>The statement <b>goes against the writer&rsquo;s view</b>.</dd><dt><span class="tg n">NOT GIVEN</span></dt><dd>You <b>cannot tell what the writer thinks</b> about this.</dd></dl>'
  };
  var CHOICES = { tf: ['TRUE', 'FALSE'], tfng: ['TRUE', 'FALSE', 'NOT GIVEN'], yng: ['YES', 'NO', 'NOT GIVEN'] };

  var ERR = {
    'bad-id': 'Type your student number using letters and numbers only.',
    'not-on-roster': 'This student number is not on the list for this exam. Check it, or raise your hand.',
    'not-ready': 'The exam is not ready yet. Please wait for your teacher.',
    'need-name': 'Please type your name.',
    'closed': 'The exam is not open. Wait for your teacher to give you the PIN.',
    'bad-pin': 'That PIN is not right. Check it and try again.',
    'pin-locked': 'Too many wrong PINs on this computer. Wait 10 minutes, or raise your hand.',
    'pin-locked-all': 'Too many wrong PINs. Please ask your teacher for a new PIN.',
    'auth': 'Please start again from your student number.',
    'gone': 'Your teacher has reset your exam. Please start again from your student number.',
    'server': 'The exam server had a problem. Please try again, or raise your hand.',
    'net': 'Cannot reach the exam server. Check the internet connection and try again.',
    'bad-request': 'Something went wrong. Please start again.'
  };

  // ---------------------------------------------------------------- helpers
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return [].slice.call((r || document).querySelectorAll(s)); }
  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function rnd(n) {
    var a = 'abcdefghijklmnopqrstuvwxyz0123456789', s = '', r = null;
    try { r = crypto.getRandomValues(new Uint8Array(n)); } catch (e) {}
    for (var i = 0; i < n; i++) s += a[(r ? r[i] : Math.floor(Math.random() * 256)) % 36];
    return s;
  }
  function mmss(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + ('0' + s % 60).slice(-2);
  }
  // Always Taipei time, whatever the computer is set to.
  function clockText(t) {
    try { return new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Taipei' }); }
    catch (e) { return new Date(t + 8 * 3600000).toISOString().slice(11, 19); }
  }
  function dur(ms) {
    if (ms == null) return 'still away';
    var s = Math.round(ms / 1000);
    return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + (s % 60) + ' s';
  }
  function store(kind) { try { var s = window[kind]; s.setItem('final:t', '1'); s.removeItem('final:t'); return s; } catch (e) { return null; } }
  var LS = store('localStorage'), SS = store('sessionStorage');
  function getJ(s, k) { try { return s ? JSON.parse(s.getItem(k) || 'null') : null; } catch (e) { return null; } }
  function setJ(s, k, v) { try { if (s) s.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function del(s, k) { try { if (s) s.removeItem(k); } catch (e) {} }

  // This browser's own random name, so the server can tell this computer from another.
  var DEVICE = (function () {
    var d = LS && LS.getItem('final:device');
    if (!/^[a-z0-9]{20}$/.test(d || '')) { d = rnd(20); if (LS) LS.setItem('final:device', d); }
    return d;
  })();

  // ---------------------------------------------------------------- talking to the server
  // POST, as text so no pre-flight is needed; if the browser cannot read the answer, the same request goes as GET.
  var useGet = false, queue = Promise.resolve();
  function fetchT(url, opts, ms) {
    var ctl = window.AbortController ? new AbortController() : null, t;
    if (ctl) { opts.signal = ctl.signal; t = setTimeout(function () { ctl.abort(); }, ms); }
    return fetch(url, opts).then(function (r) { clearTimeout(t); return r; }, function (e) { clearTimeout(t); throw e; });
  }
  function raw(body, ms) {
    var text = JSON.stringify(body);
    var post = function () { return fetchT(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: text }, ms); };
    var get = function () { return fetchT(API + (API.indexOf('?') < 0 ? '?' : '&') + 'p=' + encodeURIComponent(text) + '&t=' + Date.now(), { method: 'GET', cache: 'no-store' }, ms); };
    var p = useGet ? get() : post().catch(function () { return get().then(function (r) { useGet = true; return r; }); });
    return p.then(function (r) { return r.text(); }).then(function (t) {
      try { return JSON.parse(t); } catch (e) { throw new Error('bad answer'); }
    });
  }
  // One request at a time, so a save and a submit never cross.
  function api(body, ms) {
    var run = function () { return raw(body, ms || 25000); };
    var p = queue.then(run, run);
    queue = p.catch(function () {});
    return p;
  }

  // ---------------------------------------------------------------- state
  var G = { id: '', name: '', needName: false, pin: '' };          // the steps before the exam
  var S = null;                                                     // the exam, once it has started
  var gate = $('#gate'), card = $('#card'), examEl = $('#exam');

  function saveSession() { if (S) setJ(SS, 'final:session', { id: S.id, tok: S.tok, inExam: true }); }
  function clearSession() { del(SS, 'final:session'); }

  // One tab at a time: when the exam opens in another tab or window of this browser, this one stops.
  var TAB = rnd(12), chan = null;
  try {
    chan = new BroadcastChannel('final-exam');
    chan.onmessage = function (e) {
      var m = e.data || {};
      if (S && !S.done && m.id === S.id && m.tab !== TAB) {
        stopExam(); clearSession(); exitFs();
        showCard('<h2>Your exam is open in another tab</h2><p>Your exam goes on in the other tab or window. You can close this one.</p>');
      }
    };
  } catch (e) {}
  function claimTab() { if (chan && S) try { chan.postMessage({ id: S.id, tab: TAB }); } catch (e) {} }

  // ---------------------------------------------------------------- the steps before the exam
  var screenNo = 0;
  function showCard(html, cls) {
    screenNo++;
    examEl.hidden = true; gate.hidden = false;
    card.className = 'card' + (cls ? ' ' + cls : '');
    card.innerHTML = html;
    var f = $('input:not([hidden]), button.btn:not([disabled])', card);
    if (f) f.focus();
    window.scrollTo(0, 0);
  }
  function errBox(msg) { var e = $('.err', card); if (e) { e.innerHTML = msg; e.hidden = !msg; } }
  function busy(btn, on, text) { if (!btn) return; if (on) { btn.dataset.t = btn.textContent; btn.textContent = text || 'Please wait\u2026'; } else if (btn.dataset.t) btn.textContent = btn.dataset.t; btn.disabled = !!on; }
  function errText(r) {
    if (!r) return ERR.net;
    if (r.error === 'bad-pin' && typeof r.left === 'number') return ERR['bad-pin'] + (r.left <= 3 ? ' (' + r.left + (r.left === 1 ? ' try' : ' tries') + ' left on this computer)' : '');
    return ERR[r.error] || ERR.server;
  }

  function stepId() {
    G = { id: '', name: '', needName: false, pin: '' };
    showCard(
      '<p class="step">Step 1 of 3</p><h2>Your student number</h2>' +
      '<form id="f" autocomplete="off" novalidate>' +
      '<label class="fld">Student number<input id="g-id" maxlength="20" autocapitalize="characters" spellcheck="false" autocomplete="off"></label>' +
      '<label class="fld" id="g-name-l" hidden>Your name, as on the class list<input id="g-name" maxlength="80" spellcheck="false" autocomplete="off"></label>' +
      '<p class="err" role="alert" hidden></p>' +
      '<button type="submit" class="btn">Continue</button></form>' +
      '<p class="fine">Use your own student number. Your answers and your score are kept under it.</p>');
    var f = $('#f', card), idIn = $('#g-id', card), nameL = $('#g-name-l', card), nameIn = $('#g-name', card);
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var id = idIn.value.replace(/\s+/g, '').toUpperCase();
      if (!/^[A-Z0-9-]{3,20}$/.test(id)) { errBox(ERR['bad-id']); idIn.focus(); return; }
      if (G.needName && G.id === id) {
        var nm = nameIn.value.replace(/\s+/g, ' ').trim();
        if (!nm) { errBox(ERR['need-name']); nameIn.focus(); return; }
        G.name = nm; stepHeadset(); return;
      }
      var b = $('button', f); busy(b, true, 'Checking\u2026'); errBox('');
      api({ a: 'check', id: id }).then(function (r) {
        busy(b, false);
        if (!r.ok) { errBox(errText(r)); idIn.focus(); return; }
        G.id = id; G.needName = !!r.needName;
        if (G.needName) { nameL.hidden = false; nameIn.focus(); idIn.readOnly = true; return; }
        stepHeadset();
      }, function () { busy(b, false); errBox(ERR.net); });
    });
  }

  // A short tune in the left ear, the right ear and both, made in the browser (no file needed).
  function testSound(onStep) {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    var ctx = new AC(), notes = [523.25, 659.25, 783.99], steps = [['L', -1], ['R', 1], ['B', 0]];
    var t0 = ctx.currentTime + 0.15, STEP = 1.25;
    steps.forEach(function (st, i) {
      var out = ctx.destination, pan = null;
      if (ctx.createStereoPanner) { pan = ctx.createStereoPanner(); pan.pan.value = st[1]; pan.connect(ctx.destination); out = pan; }
      notes.forEach(function (f, j) {
        var o = ctx.createOscillator(), g = ctx.createGain(), s = t0 + i * STEP + j * 0.3;
        o.type = 'sine'; o.frequency.value = f * (st[0] === 'B' ? 1 : st[0] === 'L' ? 1 : 1.122);
        g.gain.setValueAtTime(0.0001, s);
        g.gain.exponentialRampToValueAtTime(0.32, s + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, s + 0.42);
        o.connect(g); g.connect(out); o.start(s); o.stop(s + 0.45);
      });
      setTimeout(function () { onStep(st[0]); }, Math.max(0, (t0 + i * STEP - ctx.currentTime) * 1000));
    });
    setTimeout(function () { onStep(null); try { ctx.close(); } catch (e) {} }, (t0 + 3 * STEP + 0.4 - ctx.currentTime) * 1000);
    if (ctx.resume) ctx.resume();
    return true;
  }

  function stepHeadset() {
    showCard(
      '<p class="step">Step 2 of 3</p><h2>Check your headset</h2>' +
      '<p>Put on your headset and press <b>Play the test sound</b>. You will hear a short tune in your <b>left</b> ear, then your <b>right</b> ear, then <b>both</b> ears.</p>' +
      '<div class="hs"><button type="button" class="btn alt" id="hs-play">&#9654; Play the test sound</button>' +
      '<div class="ears" aria-live="polite"><span data-e="L">Left</span><span data-e="R">Right</span><span data-e="B">Both</span></div></div>' +
      '<p class="fine">Make the sound clear and comfortable with the volume control of the computer or the headset.</p>' +
      '<div class="btns"><button type="button" class="btn" id="hs-ok" disabled>I can hear it clearly</button>' +
      '<button type="button" class="btn alt" id="hs-no">I cannot hear it</button></div>' +
      '<div class="help" id="hs-help" hidden><p><b>Please check:</b></p><ul>' +
      '<li>The headset is plugged in firmly: the USB plug, or the green socket for a headphone plug.</li>' +
      '<li>The sound of the computer is on and turned up (the speaker icon at the bottom of the screen).</li>' +
      '<li>The headset&rsquo;s own volume wheel or mute switch, if it has one.</li></ul>' +
      '<p>Then press <b>Play the test sound</b> again. If you still cannot hear it, raise your hand.</p></div>' +
      '<p class="fine"><a href="#" class="again">Not ' + esc(G.id) + '? Start again</a></p>');
    var play = $('#hs-play', card), okB = $('#hs-ok', card), ears = $$('.ears span', card);
    play.addEventListener('click', function () {
      play.disabled = true;
      var started = testSound(function (e) {
        ears.forEach(function (s) { s.classList.toggle('on', s.dataset.e === e); });
        if (e === null) { play.disabled = false; play.innerHTML = '&#9654; Play it again'; okB.disabled = false; okB.focus(); }
      });
      if (!started) { play.disabled = false; okB.disabled = false; errBox(''); }
    });
    $('#hs-no', card).addEventListener('click', function () { $('#hs-help', card).hidden = false; play.focus(); });
    okB.addEventListener('click', stepPin);
    $('.again', card).addEventListener('click', function (e) { e.preventDefault(); stepId(); });
  }

  function stepPin() {
    showCard(
      '<p class="step">Step 3 of 3</p><h2>Exam PIN</h2>' +
      '<p>Type the 6-digit PIN that your teacher gives you in class.</p>' +
      '<form id="f" autocomplete="off" novalidate><input id="g-pin" class="pin" inputmode="numeric" maxlength="6" autocomplete="off" aria-label="PIN">' +
      '<p class="err" role="alert" hidden></p><button type="submit" class="btn">Open the exam</button></form>' +
      '<p class="fine"><a href="#" class="again">Not ' + esc(G.id) + '? Start again</a></p>');
    var f = $('#f', card), pin = $('#g-pin', card);
    pin.addEventListener('input', function () { pin.value = pin.value.replace(/\D/g, '').slice(0, 6); });
    $('.again', card).addEventListener('click', function (e) { e.preventDefault(); stepId(); });
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!/^\d{6}$/.test(pin.value)) { errBox('The PIN has 6 digits.'); pin.focus(); return; }
      var b = $('button', f); busy(b, true, 'Checking\u2026'); errBox('');
      G.pin = pin.value;
      startCall().then(function (r) {
        busy(b, false);
        if (!r.ok) { errBox(errText(r)); pin.select(); return; }
        afterStart(r);
      }, function () { busy(b, false); errBox(ERR.net); });
    });
  }
  function startCall() { return api({ a: 'start', id: G.id, name: G.name, cls: LINK_CLASS, pin: G.pin, d: DEVICE }); }

  function afterStart(r) {
    G.tok = r.tok;
    if (r.state === 'new') return stepConfirm(r);
    if (r.state === 'elsewhere') return stepElsewhere(r);
    if (r.state === 'submitted') return showDone(r);
    if (r.state === 'exam') return stepWelcome(r, r.moved ? 'moved' : 'back');
    if (r.state === 'moved') return showMoved();
    showCard('<h2>Something went wrong</h2><p>' + ERR.server + '</p><button class="btn" type="button">Start again</button>');
    $('button', card).addEventListener('click', stepId);
  }

  function rules(max) {
    return '<ul class="rules">' +
      '<li><b>Stay on the exam page until you submit.</b> Going to another tab, app or window, or out of full screen, is recorded.' +
      (max ? ' The ' + ordinal(max) + ' time, your exam is <b>submitted automatically</b>.' : '') + '</li>' +
      '<li>The clock starts when you press Start. When the time is up, your answers are submitted automatically.</li>' +
      '<li>Your answers are saved as you go. If there is a problem with your computer, raise your hand: your teacher can move you to another computer with your answers and your time.</li>' +
      '<li>Copying, pasting and printing are turned off.</li></ul>';
  }
  function ordinal(n) { return n === 1 ? 'first' : n === 2 ? 'second' : n === 3 ? 'third' : n + 'th'; }

  function stepConfirm(r) {
    showCard(
      '<h2>Check your details</h2>' +
      '<dl class="me"><dt>Name</dt><dd>' + esc(r.name) + '</dd><dt>Student number</dt><dd>' + esc(r.id) + '</dd>' +
      (r.cls ? '<dt>Class</dt><dd>' + esc(r.cls) + '</dd>' : '') + '</dl>' +
      '<p><b>' + esc(r.title || 'Final exam') + '</b>: ' + r.minutes + ' minutes' +
      (r.sections && r.sections.length ? ', in ' + r.sections.length + ' sections (' + r.sections.map(esc).join(', ') + '). You can move between the sections at any time and submit once at the end.' : '.') + '</p>' +
      rules(r.maxDeps) +
      '<p class="err" role="alert" hidden></p>' +
      '<div class="btns"><button type="button" class="btn" id="c-go">Start the exam</button>' +
      '<button type="button" class="btn alt" id="c-no">This is not me</button></div>');
    $('#c-no', card).addEventListener('click', stepId);
    var go = $('#c-go', card);
    go.addEventListener('click', function () {
      goFs();
      busy(go, true, 'Starting\u2026'); errBox('');
      api({ a: 'begin', id: G.id, name: G.name, cls: LINK_CLASS, pin: G.pin, d: DEVICE, tok: G.tok }).then(function (r2) {
        busy(go, false);
        if (!r2.ok) {
          exitFs();
          // The teacher changed or closed the PIN meanwhile: type it again.
          if (/^(bad-pin|closed|pin-locked)/.test(r2.error)) { stepPin(); errBox(errText(r2)); return; }
          errBox(errText(r2)); return;
        }
        if (r2.state === 'exam') return enterExam(r2, '');
        afterStart(r2);
      }, function () { busy(go, false); errBox(ERR.net); });
    });
  }

  // why: 'moved' (the teacher paused it and it came to this computer), 'reload' (this page was reloaded),
  // 'back' (the exam page was closed on this computer and opened again). A reload or a close during the exam
  // counts as leaving the exam page.
  function stepWelcome(r, why) {
    var paused = r.status === 'paused';
    var away = paused || why === 'moved' ? '' : why === 'reload' ? 'reloaded the page' : 'closed the exam page';
    showCard(
      '<h2>' + (why === 'reload' ? 'Your exam' : 'Welcome back, ' + esc(r.name)) + '</h2>' +
      (why === 'moved' ? '<p>Your exam has moved to this computer. ' : '<p>') + 'Your answers are here, and you have <b>' + mmss(r.remaining) + '</b> left.</p>' +
      (paused ? '<p class="note">Your exam is paused. Your time will continue when your teacher restarts it.</p>' : '') +
      (away ? '<p class="warn">The exam page was ' + (why === 'reload' ? 'reloaded' : 'closed') + ' during the exam. This has been recorded as leaving the exam page.</p>' : '') +
      '<div class="btns"><button type="button" class="btn">Continue the exam</button></div>');
    $('button', card).addEventListener('click', function () { goFs(); enterExam(r, away); });
  }

  function stepElsewhere(r) {
    showCard(
      '<h2>Your exam is open on another computer</h2>' +
      '<p>To go on here, ask your teacher to <b>pause</b> your exam. This page will continue by itself when it is paused.</p>' +
      '<p class="wait"><span class="spin" aria-hidden="true"></span> Waiting for your teacher\u2026</p>' +
      '<p class="err" role="alert" hidden></p>' +
      '<p class="fine"><a href="#" class="again">Not ' + esc(r.name || G.id) + '? Start again</a></p>');
    var mine = screenNo, alive = function () { return screenNo === mine; };
    $('.again', card).addEventListener('click', function (e) { e.preventDefault(); stepId(); });
    (function poll() {
      setTimeout(function () {
        if (!alive()) return;
        startCall().then(function (r2) {
          if (!alive()) return;
          if (!r2.ok) { if (r2.error === 'bad-pin' || r2.error === 'closed') { stepPin(); errBox(errText(r2)); } else { errBox(errText(r2)); poll(); } return; }
          if (r2.state === 'elsewhere') { errBox(''); poll(); return; }
          afterStart(r2);
        }, function () { if (alive()) { errBox(ERR.net); poll(); } });
      }, WAIT_MS);
    })();
  }

  function showDone(r) {
    stopExam();
    clearSession();
    exitFs();
    var secs = (r.sections || []).filter(function (s) { return s.outOf; });
    showCard(
      '<h2>Exam submitted</h2>' +
      (typeof r.score === 'number' ? '<p class="score">Your score: <b>' + r.score + ' / ' + r.outOf + '</b></p>' : '') +
      (secs.length > 1 ? '<ul class="secs">' + secs.map(function (s) { return '<li>' + esc(s.title) + ' <b>' + s.score + ' / ' + s.outOf + '</b></li>'; }).join('') + '</ul>' : '') +
      '<p>Your answers have been saved' + (r.name ? ' for ' + esc(r.name) + ' (' + esc(r.id) + ')' : '') + '. You can leave the computer now.</p>' +
      '<div class="btns"><button type="button" class="btn">Finish</button></div>', 'done');
    $('button', card).addEventListener('click', function () { stepId(); });
  }

  function showMoved() {
    stopExam();
    clearSession();
    exitFs();
    showCard('<h2>Your exam has moved</h2><p>Your exam goes on on another computer. You can close this window.</p>' +
             '<div class="btns"><button type="button" class="btn alt">Back to the start</button></div>');
    $('button', card).addEventListener('click', stepId);
  }

  // ---------------------------------------------------------------- full screen
  var ignoreUntil = 0;
  function fsEl() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function canFs() { var d = document.documentElement; return !!(d.requestFullscreen || d.webkitRequestFullscreen); }
  function goFs() {
    if (!canFs() || fsEl()) return;
    ignoreUntil = Date.now() + 1500;
    var d = document.documentElement;
    try { var p = d.requestFullscreen ? d.requestFullscreen() : d.webkitRequestFullscreen(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
  }
  function exitFs() {
    if (!fsEl()) return;
    ignoreUntil = Date.now() + 1500;
    try { var p = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
  }

  // ---------------------------------------------------------------- the paper
  function hexBytes(h) { var a = new Uint8Array(h.length / 2); for (var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
  function decrypt(buf, keyHex) {
    return crypto.subtle.importKey('raw', hexBytes(keyHex), { name: 'AES-GCM' }, false, ['decrypt']).then(function (k) {
      return crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(buf, 0, 12) }, k, new Uint8Array(buf, 12));
    });
  }
  function getBin(url) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); });
  }
  function loadPaper(r) {
    var base = 'exams/' + encodeURIComponent(r.exam) + '/';
    return getBin(base + encodeURIComponent(r.ver) + '.bin?b=' + encodeURIComponent(r.build || ''))
      .then(function (b) { return decrypt(b, r.pkey); })
      .then(function (p) { var paper = JSON.parse(new TextDecoder().decode(p)); paper.base = base; return paper; });
  }

  // ---------------------------------------------------------------- the exam
  // away: why the page was left (a reload, or closing it), to record when the exam opens again; '' if not.
  function enterExam(r, away) {
    showCard('<h2>Opening your exam\u2026</h2><p class="wait"><span class="spin" aria-hidden="true"></span> Loading the questions.</p>');
    loadPaper(r).then(function (paper) {
      S = {
        id: r.id, name: r.name, cls: r.cls, tok: r.tok, exam: r.exam, ver: r.ver, build: r.build, paper: paper,
        status: r.status, answers: {}, rev: 0, sentRev: 0, seq: r.seq || 0, events: [], depBase: r.deps || 0, depPrefix: r.depLog || '',
        maxDeps: r.maxDeps || 0, lastOk: Date.now(), clock: { left: r.remaining, at: performance.now(), run: r.status === 'running' },
        finishing: false, done: false, sec: 0, timers: {}, warned: {}
      };
      // Answers kept on this computer that the server has not had yet (a reload just after a change).
      // Departures: this computer's own list; those from another computer (after a move) come from the server.
      var local = getJ(LS, localKey());
      var same = local && local.dev === DEVICE && local.seq === S.seq;
      if (same && local.rev > (local.sentRev || 0)) { S.answers = local.answers || {}; S.rev = 1; }
      else S.answers = r.answers || {};
      if (same && local.events) { S.events = local.events; S.depBase = local.depBase || 0; S.depPrefix = local.depPrefix || ''; }
      render(paper);
      restoreAll();
      gate.hidden = true; examEl.hidden = false;
      saveSession();
      claimTab();
      if (away && r.status === 'running') depart(away, true, 0);
      setStatus(r.status === 'paused' ? 'paused' : 'running', r.remaining, 0);
      showSection(Math.min(S.sec, paper.sections.length - 1));
      S.timers.tick = setInterval(tick, 250);
      schedule(r.status === 'paused' ? 1500 : 1000 + Math.random() * 4000);
      loadAudio();
    }, function () {
      showCard('<h2>The exam could not be opened</h2><p>' + ERR.net + '</p><div class="btns"><button type="button" class="btn">Try again</button></div>');
      $('button', card).addEventListener('click', function () { enterExam(r, away); });
    });
  }
  function localKey() { return 'final:ans:' + S.exam + ':' + S.id; }
  function keepLocal() {
    setJ(LS, localKey(), { dev: DEVICE, answers: S.answers, rev: S.rev, sentRev: S.sentRev, seq: S.seq, events: S.events,
                           depBase: S.depBase, depPrefix: S.depPrefix, at: Date.now() });
  }
  function nDeps() { return S.depBase + S.events.length; }

  function stopExam() {
    if (!S) return;
    S.done = true;
    clearInterval(S.timers.tick); clearTimeout(S.timers.sync);
    $$('audio', examEl).forEach(function (a) { try { a.pause(); } catch (e) {} });
    closeVeil();
  }

  // ---------- rendering
  function render(paper) {
    var bar = $('#xtabs'), main = $('#xsecs');
    bar.innerHTML = ''; main.innerHTML = '';
    $('#xwho').innerHTML = '<b>' + esc(S.name) + '</b><span>' + esc(S.id) + '</span>';
    document.title = (paper.title || 'Final exam') + ' \u00b7 ' + S.id;
    paper.sections.forEach(function (sec, si) {
      var tab = el('button', 'xtab', esc(sec.title) + ' <span class="cnt"></span>');
      tab.type = 'button'; tab.setAttribute('role', 'tab'); tab.dataset.i = si;
      tab.addEventListener('click', function () { showSection(si); });
      bar.appendChild(tab);

      var box = el('section', 'xsec'); box.dataset.i = si; box.hidden = true;
      box.appendChild(el('div', 'sechead', '<p class="pn">Section ' + (si + 1) + ' of ' + paper.sections.length + '</p><h1>' + esc(sec.title) + '</h1>' + (sec.intro ? '<div class="intro">' + sec.intro + '</div>' : '')));
      sec.parts.forEach(function (part, pi) { box.appendChild(renderPart(sec, part, si + '-' + pi)); });
      var nav = el('div', 'secnav');
      if (si > 0) { var pv = el('button', 'btn alt', '&larr; ' + esc(paper.sections[si - 1].title)); pv.type = 'button'; pv.addEventListener('click', function () { showSection(si - 1); }); nav.appendChild(pv); }
      var last = si === paper.sections.length - 1;
      var nx = el('button', 'btn', last ? 'Finish and submit' : 'Next: ' + esc(paper.sections[si + 1].title) + ' &rarr;');
      nx.type = 'button'; nx.addEventListener('click', function () { if (last) askSubmit(); else showSection(si + 1); });
      nav.appendChild(nx);
      box.appendChild(nav);
      main.appendChild(box);
    });
  }

  function qRange(groups) {
    var all = [];
    groups.forEach(function (g) { g.qs.forEach(function (q) { all.push(q.n); }); });
    if (!all.length) return '';
    var a = String(all[0]).split(/[-\u2013]/)[0], b = String(all[all.length - 1]).split(/[-\u2013]/).pop();
    return a === b ? 'Question ' + a : 'Questions ' + a + '\u2013' + b;
  }

  function renderPart(sec, part, uid) {
    var listening = sec.kind === 'listening' && part.audio;
    var p = el('div', 'part ' + (listening ? 'listen' : 'read'));
    p.appendChild(el('div', 'parthead', (part.label ? '<span class="pn">' + esc(part.label) + '</span>' : '') +
      (part.title ? '<h2>' + esc(part.title) + '</h2>' : '') + '<span class="meta">' + qRange(part.groups) + '</span>'));
    var split = el('div', 'split');
    if (listening) {
      var pl = el('div', 'player');
      pl.innerHTML = '<div class="aud"><p class="at">' + esc(part.audio.label || 'Listen') + '</p>' +
        '<p class="aload"><span class="spin" aria-hidden="true"></span> Loading the recording\u2026</p>' +
        '<audio controls preload="auto" controlslist="nodownload noplaybackrate" hidden></audio>' +
        '<button type="button" class="ctl sm aback" hidden>&#8634; Back 5 seconds</button></div>' +
        '<p class="ptip">Use the player to play, pause, go back or play again.</p>';
      pl.querySelector('.aud').audioSpec = part.audio;
      split.appendChild(pl);
    } else if (part.text) {
      var tools = el('div', 'hlbar', '<button type="button" class="ctl sm hlb">Highlight</button><button type="button" class="ctl sm hlc">Clear highlights</button>' +
        '<span class="hint">Select words in the text, then press <b>Highlight</b>. Click a highlight to remove it.</span>');
      p.appendChild(tools);
      split.appendChild(el('article', 'text', part.text));
    }
    var qs = el('div', 'qs');
    part.groups.forEach(function (g) {
      var gr = el('div', 'grp');
      if (g.h) gr.appendChild(el('h4', null, g.h));
      if (g.ins) gr.appendChild(el('p', 'ins', g.ins));
      if (g.guide) gr.appendChild(el('div', 'guide', GUIDES[g.guide] || g.guide));
      if (g.list) {
        var l = el('div', 'list');
        g.list.forEach(function (it) { l.appendChild(el('div', null, '<b>' + esc(it[0]) + '</b>' + it[1])); });
        gr.appendChild(l);
      }
      if (g.words) gr.appendChild(el('div', 'wbox', '<span class="wl">Word box</span>' + g.words.map(function (w) { return '<span class="w">' + esc(w) + '</span>'; }).join('')));
      g.qs.forEach(function (q, qi) { gr.appendChild(buildQ(q, g, uid + '-' + qi)); });
      qs.appendChild(gr);
    });
    split.appendChild(qs);
    p.appendChild(split);
    return p;
  }

  function buildQ(q, g, uid) {
    var d = el('div', 'q'); d.qd = q; d.dataset.k = q.k;
    var qid = 'q' + uid;
    if (q.t === 'gap' || q.t === 'box') {
      var p = el('p', 'qt', '<span class="qn">' + esc(q.n) + '</span>' + (q.q ? q.q + ' ' : '') + (q.pre || '') + ' ');
      var f;
      if (q.t === 'gap') {
        f = document.createElement('input');
        f.type = 'text'; f.autocomplete = 'off'; f.spellcheck = false; f.maxLength = 60;
      } else {
        f = document.createElement('select');
        f.appendChild(new Option('choose\u2026', ''));
        (q.words || g.words || []).forEach(function (w) { f.appendChild(new Option(w, w)); });
      }
      f.className = 'field'; f.id = qid; f.setAttribute('aria-label', 'Answer ' + q.n);
      p.appendChild(f);
      if (q.post) p.appendChild(document.createTextNode(' '));
      p.insertAdjacentHTML('beforeend', q.post || '');
      d.appendChild(p);
      if (q.lim) d.appendChild(el('p', 'lim', 'No more than ' + (q.lim === 1 ? 'ONE word' : q.lim === 2 ? 'TWO words' : q.lim === 3 ? 'THREE words' : q.lim + ' words') + '.'));
    } else {
      var lab = el('p', 'qt', '<span class="qn">' + esc(q.n) + '</span>' + (q.q || '') + (q.m > 1 && q.t !== 'multi' ? ' <span class="mk">(' + q.m + ' marks)</span>' : ''));
      lab.id = qid;
      d.appendChild(lab);
      if (q.t === 'sel') {
        var s = document.createElement('select');
        s.className = 'field'; s.setAttribute('aria-labelledby', qid);
        s.appendChild(new Option('Choose\u2026', ''));
        (q.list || g.list || []).forEach(function (it) { s.appendChild(new Option(it[0] + '  ' + String(it[1]).replace(/<[^>]+>/g, ''), it[0])); });
        d.appendChild(s);
      } else {
        var row = CHOICES[q.t];
        var o = el('div', 'opts' + (row ? ' row' + (row.length === 2 ? ' row2' : '') : ''));
        o.setAttribute('role', 'group'); o.setAttribute('aria-labelledby', qid);
        var keys = row || q.o.map(function (_, i) { return 'ABCDEFGHIJ'[i]; });
        keys.forEach(function (k, i) {
          var b = el('button', 'opt', row ? k : '<span class="k">' + k + '</span> <span class="t">' + q.o[i] + '</span>');
          b.type = 'button'; b.dataset.k = k; b.setAttribute('aria-pressed', 'false');
          o.appendChild(b);
        });
        if (q.t === 'multi') d.appendChild(el('p', 'lim', q.pick ? 'Choose ' + ['', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE'][q.pick] + ' letters.' : 'Choose all the correct answers.'));
        d.appendChild(o);
      }
    }
    return d;
  }

  // ---------- answers
  function valueOf(q) {
    var t = q.qd.t;
    if (t === 'gap') return $('input', q).value.replace(/\s+/g, ' ').trim();
    if (t === 'box' || t === 'sel') return $('select', q).value;
    var k = $$('.opt.sel', q).map(function (b) { return b.dataset.k; });
    if (t === 'multi') return k.sort();
    return k[0] || '';
  }
  function setValue(q, v) {
    var t = q.qd.t;
    if (t === 'gap') { $('input', q).value = v || ''; return; }
    if (t === 'box' || t === 'sel') { $('select', q).value = v || ''; return; }
    var want = [].concat(v || []);
    $$('.opt', q).forEach(function (b) { var on = want.indexOf(b.dataset.k) > -1; b.classList.toggle('sel', on); b.setAttribute('aria-pressed', String(on)); });
  }
  function empty(v) { return v == null || v === '' || (Array.isArray(v) && !v.length); }
  function store1(q) {
    if (!S || S.done) return;
    var v = valueOf(q), k = q.qd.k;
    if (empty(v)) delete S.answers[k]; else S.answers[k] = v;
    S.rev++;
    keepLocal();
    counts();
  }
  function restoreAll() { $$('.q', examEl).forEach(function (q) { setValue(q, S.answers[q.qd.k]); }); counts(); }
  // Counted by question numbers: "6-7, choose TWO letters" is two questions, one for each letter chosen.
  function span(qd) { var m = String(qd.k).match(/^(\d+)-(\d+)$/); return m ? Math.max(1, m[2] - m[1] + 1) : 1; }
  function got(qd) {
    var v = S.answers[qd.k];
    if (empty(v)) return 0;
    return qd.t === 'multi' && qd.pick ? Math.min(v.length, span(qd)) : span(qd);
  }
  function counts() {
    $$('.xsec', examEl).forEach(function (sec, i) {
      var n = 0, all = 0;
      $$('.q', sec).forEach(function (q) { n += got(q.qd); all += span(q.qd); });
      var tab = $$('.xtab', examEl)[i];
      $('.cnt', tab).textContent = n + '/' + all;
      tab.classList.toggle('all', n === all);
    });
  }
  function locked() { return !S || S.done || S.finishing || S.status !== 'running'; }

  function onClick(e) {
    var b = e.target.closest('.opt');
    if (b && !locked()) {
      var q = b.closest('.q'), qd = q.qd;
      if (qd.t === 'multi') {
        var on = !b.classList.contains('sel');
        if (on && qd.pick && $$('.opt.sel', q).length >= qd.pick) return;
        b.classList.toggle('sel', on); b.setAttribute('aria-pressed', String(on));
      } else {
        $$('.opt', q).forEach(function (o) { o.classList.remove('sel'); o.setAttribute('aria-pressed', 'false'); });
        b.classList.add('sel'); b.setAttribute('aria-pressed', 'true');
      }
      store1(q);
      return;
    }
    var bk = e.target.closest('.aback');
    if (bk) { var au = $('audio', bk.closest('.aud')); au.currentTime = Math.max(0, au.currentTime - 5); return; }
    if (e.target.closest('.hlc')) { $$('mark.hl', e.target.closest('.part')).forEach(unwrap); return; }
    var h = e.target.closest('mark.hl');
    if (h) { var s = window.getSelection(); if (!s || s.isCollapsed) unwrap(h); }
  }
  function onChange(e) { var q = e.target.closest('.q'); if (q && e.target.matches('select')) { if (locked()) { setValue(q, S.answers[q.qd.k]); return; } store1(q); } }
  function onInput(e) { var q = e.target.closest('.q'); if (q && e.target.matches('input')) { if (locked()) { setValue(q, S.answers[q.qd.k]); return; } store1(q); } }

  function showSection(i) {
    if (!S) return;
    S.sec = i;
    $$('.xsec', examEl).forEach(function (s, j) { s.hidden = j !== i; });
    $$('.xtab', examEl).forEach(function (t, j) { t.classList.toggle('on', j === i); t.setAttribute('aria-selected', String(j === i)); });
    window.scrollTo(0, 0);
    if (S.rev > S.sentRev) schedule(300);        // save when moving on
  }

  // ---------- audio (decrypted in the browser, played from memory)
  function loadAudio() {
    var auds = $$('.aud', examEl);
    (function next(i) {
      if (i >= auds.length || !S || S.done) return;
      var box = auds[i], spec = box.audioSpec, a = $('audio', box);
      getBin(S.paper.base + spec.src).then(function (b) { return decrypt(b, spec.key); }).then(function (plain) {
        a.src = URL.createObjectURL(new Blob([plain], { type: spec.type || 'audio/mpeg' }));
        a.hidden = false; $('.aback', box).hidden = false; $('.aload', box).remove();
        next(i + 1);
      }, function () {
        var l = $('.aload', box);
        l.innerHTML = 'The recording could not be loaded. <button type="button" class="ctl sm">Try again</button>';
        $('button', l).addEventListener('click', function () { l.innerHTML = '<span class="spin" aria-hidden="true"></span> Loading the recording\u2026'; loadAudioOne(box); });
        next(i + 1);
      });
    })(0);
    // One recording at a time.
    auds.forEach(function (box) {
      $('audio', box).addEventListener('play', function (e) { $$('audio', examEl).forEach(function (o) { if (o !== e.target) o.pause(); }); });
    });
  }
  function loadAudioOne(box) {
    var spec = box.audioSpec, a = $('audio', box);
    getBin(S.paper.base + spec.src).then(function (b) { return decrypt(b, spec.key); }).then(function (plain) {
      a.src = URL.createObjectURL(new Blob([plain], { type: spec.type || 'audio/mpeg' }));
      a.hidden = false; $('.aback', box).hidden = false; var l = $('.aload', box); if (l) l.remove();
    }, function () { var l = $('.aload', box); if (l) l.innerHTML = 'The recording could not be loaded. Raise your hand.'; });
  }

  // ---------- clock
  function left() { var c = S.clock; return c.run ? c.left - (performance.now() - c.at) : c.left; }
  function setStatus(status, remaining, rtt) {
    S.status = status;
    S.clock = { left: remaining - (status === 'running' ? (rtt || 0) / 2 : 0), at: performance.now(), run: status === 'running' };
    examEl.classList.toggle('paused', status !== 'running');
    $('#xmain').inert = status !== 'running';
    if (status !== 'running') $$('audio', examEl).forEach(function (a) { try { a.pause(); } catch (e) {} });
    tick();
  }
  function tick() {
    if (!S || S.done) return;
    var ms = left(), c = $('#xclock');
    c.textContent = mmss(ms);
    c.classList.toggle('low', ms <= 5 * 60000); c.classList.toggle('vlow', ms <= 60000);
    if (S.status === 'running' && !S.finishing) {
      if (ms <= 5 * 60000 && ms > 4 * 60000 && !S.warned[5]) { S.warned[5] = 1; toast('5 minutes left.'); }
      if (ms <= 60000 && ms > 30000 && !S.warned[1]) { S.warned[1] = 1; toast('1 minute left. Check your answers.'); }
      if (ms <= 0) timeUp();
    }
    var since = Date.now() - S.lastOk, sv = $('#xsave');
    if (S.finishing) return;
    if (since > 45000) { sv.textContent = 'Not saved for ' + Math.floor(since / 60000 || 1) + ' min: check the connection'; sv.className = 'xsave bad'; }
    else if (S.rev > S.sentRev) { sv.textContent = 'Saving soon'; sv.className = 'xsave'; }
    else { sv.textContent = 'All answers saved'; sv.className = 'xsave ok'; }
  }
  var toastT = null;
  function toast(msg) {
    var t = $('#xtoast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, 6000);
  }

  // ---------- saving and hearing from the server
  function schedule(ms) {
    if (!S || S.done) return;
    clearTimeout(S.timers.sync);
    S.timers.sync = setTimeout(syncNow, ms);
  }
  function depLog() {
    var s = S.events.map(function (e) { return clockText(e.at) + ' ' + e.kind + ' (' + dur(e.ms) + ')'; }).join('; ');
    if (S.depPrefix) s = S.depPrefix + (s ? '; ' + s : '');
    return s.length > 1800 ? '\u2026' + s.slice(-1800) : s;
  }
  function syncNow() {
    if (!S || S.done || S.finishing || S.syncing) return;
    S.syncing = true;
    // pz: this page knows it is paused, so this request carries every answer (the teacher page then says "answers saved").
    var body = { a: 'sync', id: S.id, d: DEVICE, tok: S.tok, pz: S.status === 'paused' ? 1 : 0 }, rev = S.rev, sent = false;
    if (S.rev > S.sentRev) { sent = true; body.seq = S.seq + 1; body.ans = S.answers; body.deps = nDeps(); body.log = depLog(); }
    var t0 = performance.now();
    api(body, 20000).then(function (r) {
      S.syncing = false;
      if (S.done || S.finishing) return;
      if (!r.ok) {
        if (r.error === 'auth' || r.error === 'gone') return lost(r.error);
        return schedule(8000);
      }
      S.lastOk = Date.now();
      if (r.status === 'moved') return showMoved();
      if (r.status === 'submitted' || r.state === 'submitted') return showDone(r);
      if (sent) { S.seq = Math.max(S.seq, body.seq); S.sentRev = rev; } else if (typeof r.seq === 'number') S.seq = Math.max(S.seq, r.seq);
      keepLocal();
      if (typeof r.maxDeps === 'number') S.maxDeps = r.maxDeps;
      var was = S.status;
      // While paused, another computer may hold newer answers (after a move): take the server's, unless we have unsaved ones.
      if (r.status === 'paused' && r.answers && S.rev === S.sentRev) { S.answers = r.answers; restoreAll(); }
      setStatus(r.status, r.remaining, performance.now() - t0);
      if (r.status === 'paused' && was !== 'paused') pausedVeil();
      else if (r.status === 'paused') pausedVeil(true);
      else if (was === 'paused') resumedVeil();
      if (S.timeUpCheck) { S.timeUpCheck = false; if (r.status === 'running' && r.remaining <= 0) return submitNow('time up'); }
      schedule(r.status === 'paused' ? PAUSED_SYNC_MS : SYNC_MS + (Math.random() - 0.5) * 4000);
    }, function () {
      S.syncing = false;
      if (S.timeUpCheck) { S.timeUpCheck = false; return submitNow('time up'); }
      schedule(6000);
    });
  }
  function lost(code) {
    stopExam(); clearSession(); exitFs();
    showCard('<h2>Please start again</h2><p>' + (ERR[code] || ERR.auth) + '</p><div class="btns"><button type="button" class="btn">Start again</button></div>');
    $('button', card).addEventListener('click', stepId);
  }

  function timeUp() {
    if (S.timeUpCheck || S.finishing) return;
    // Ask the server first: the teacher may have given more time.
    S.timeUpCheck = true;
    clearTimeout(S.timers.sync);
    if (S.syncing) return;
    syncNow();
  }

  // ---------- overlays (one at a time)
  var veil = null;
  function openVeil(kind, html, dim) {
    closeVeil();
    veil = el('div', 'veil' + (dim ? ' dim' : ''));
    veil.kind = kind;
    veil.innerHTML = '<div class="vcard" role="dialog" aria-modal="true">' + html + '</div>';
    document.body.appendChild(veil);
    var b = $('button', veil); if (b) b.focus();
    return veil;
  }
  function closeVeil() { if (veil) { veil.remove(); veil = null; } }
  function pausedVeil(update) {
    var ack = S.rev === S.sentRev;
    var line = ack ? '<p class="ok">Your answers are saved.</p>' : '<p class="note">Saving your answers\u2026</p>';
    if (update && veil && veil.kind === 'paused') { $('.vstat', veil).innerHTML = line; return; }
    openVeil('paused', '<h2>Your teacher has paused your exam</h2><p>Your clock has stopped at <b>' + mmss(left()) + '</b>. Please wait.</p>' +
      '<div class="vstat">' + line + '</div>' +
      '<p class="fine">If you are moving to another computer, open the exam there and type your student number and the PIN. Your answers and your time go with you.</p>', true);
    if (!ack) schedule(200);
  }
  function resumedVeil() {
    openVeil('resumed', '<h2>Your exam has restarted</h2><p>Your clock is running again: <b>' + mmss(left()) + '</b> left.</p><button type="button" class="btn">Continue</button>', true);
    $('button', veil).addEventListener('click', function () { closeVeil(); goFs(); });
  }

  // ---------- submitting
  function unanswered() {
    var out = [];
    S.paper.sections.forEach(function (sec, i) {
      var qs = $$('.q', $$('.xsec', examEl)[i]), n = 0, all = 0;
      qs.forEach(function (q) { n += got(q.qd); all += span(q.qd); });
      var miss = qs.filter(function (q) { return got(q.qd) < span(q.qd); }).map(function (q) { return q.qd.n; });
      out.push({ title: sec.title, total: all, done: n, miss: miss });
    });
    return out;
  }
  function askSubmit() {
    if (locked()) return;
    var u = unanswered(), any = u.some(function (s) { return s.miss.length; });
    openVeil('confirm', '<h2>Submit your exam?</h2><ul class="sum">' + u.map(function (s) {
        return '<li><b>' + esc(s.title) + '</b>: ' + s.done + ' of ' + s.total + ' answered' +
          (s.miss.length ? '<br><span class="miss">Not answered: ' + s.miss.map(esc).join(', ') + '</span>' : '') + '</li>';
      }).join('') + '</ul>' +
      (any ? '<p class="note">You still have time to answer the missing questions.</p>' : '') +
      '<p>After you submit, you cannot change your answers.</p>' +
      '<div class="btns"><button type="button" class="btn" id="v-yes">Submit my answers</button><button type="button" class="btn alt" id="v-no">Go back to the exam</button></div>', true);
    $('#v-no', veil).addEventListener('click', closeVeil);
    $('#v-yes', veil).addEventListener('click', function () { submitNow('by the student'); });
  }

  function submitNow(why) {
    if (!S || S.done || S.finishing) return;
    S.finishing = true;
    clearTimeout(S.timers.sync);
    $$('audio', examEl).forEach(function (a) { try { a.pause(); } catch (e) {} });
    var title = why === 'time up' ? 'Time is up' : /left the page/.test(why) ? 'Your exam is being submitted' : 'Submitting your answers';
    openVeil('submitting', '<h2>' + title + '</h2>' +
      (/left the page/.test(why) ? '<p class="warn">You left the exam page ' + nDeps() + ' times, so your answers are being submitted automatically.</p>' : '') +
      '<p class="wait"><span class="spin" aria-hidden="true"></span> <span class="vmsg">Sending your answers\u2026</span></p>', true);
    var tries = 0;
    (function send() {
      api({ a: 'submit', id: S.id, d: DEVICE, tok: S.tok, seq: S.seq + 1, ans: S.answers, deps: nDeps(), log: depLog(), why: why, build: S.build }, 30000).then(function (r) {
        if (r.ok) { del(LS, localKey()); return showDone(r); }
        if (r.error === 'paused') { S.finishing = false; setStatus('paused', left(), 0); pausedVeil(); return schedule(PAUSED_SYNC_MS); }
        if (r.error === 'moved') return showMoved();
        if (r.error === 'auth' || r.error === 'gone') return lost(r.error);
        again();
      }, again);
      function again() {
        tries++;
        var m = veil && $('.vmsg', veil);
        if (m) m.textContent = tries < 3 ? 'Sending your answers\u2026' : 'Still trying to send your answers. They are kept on this computer. Do not close this window; raise your hand.';
        setTimeout(send, Math.min(15000, 2000 * tries));
      }
    })();
  }

  // ---------- leaving the page (as in the quiz exam mode)
  var awayAt = null, blurT = null, unloading = false;
  function counting() { return S && !S.done && !S.finishing && S.status === 'running' && !examEl.hidden && !unloading; }
  // ms === 0: a reload or a closed page, recorded when the exam opens again (the welcome screen has said so).
  function depart(kind, sure, ms) {
    if (ms === 0) {
      S.events.push({ at: Date.now(), kind: kind, ms: 0 }); S.rev++; keepLocal();
      if (S.maxDeps && nDeps() >= S.maxDeps) submitNow('left the page ' + nDeps() + ' times');
      return;
    }
    if (!counting() || awayAt !== null || (!sure && Date.now() < ignoreUntil)) return;
    awayAt = Date.now();
    S.events.push({ at: awayAt, kind: kind, ms: null });
    S.rev++; keepLocal();
    if (S.maxDeps && nDeps() >= S.maxDeps) submitNow('left the page ' + nDeps() + ' times');
  }
  function back() {
    if (awayAt === null || !S) return;
    var ev = S.events[S.events.length - 1];
    ev.ms = Date.now() - awayAt; awayAt = null;
    S.rev++; keepLocal();
    if (S.finishing || S.done) return;
    warnVeil();
    schedule(500);
  }
  function warnVeil() {
    var n = nDeps(), max = S.maxDeps, rest = max - n;
    openVeil('left', '<h2>You left the exam page</h2><p class="warn">This has been recorded' + (max ? ' (' + n + ' of ' + max + ')' : ' (' + n + (n === 1 ? ' time' : ' times') + ')') + '.</p>' +
      (max ? '<p>' + (rest === 1 ? 'If you leave <b>once more</b>, your exam will be submitted automatically.' : 'If you leave ' + rest + ' more times, your exam will be submitted automatically.') + '</p>' : '') +
      '<button type="button" class="btn">Back to the exam</button>', true);
    $('button', veil).addEventListener('click', function () { closeVeil(); goFs(); });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { clearTimeout(blurT); depart('switched tab or app', true); }
    else back();
  });
  window.addEventListener('blur', function () {
    clearTimeout(blurT);
    blurT = setTimeout(function () { if (!document.hasFocus()) depart('switched to another window'); }, 400);
  });
  window.addEventListener('focus', function () { clearTimeout(blurT); if (document.visibilityState !== 'hidden') back(); });
  function onFs() {
    if (fsEl() || !counting() || awayAt !== null) return;
    depart('left full screen');
    if (awayAt !== null) setTimeout(function () { if (document.visibilityState !== 'hidden' && document.hasFocus()) back(); }, 300);
  }
  document.addEventListener('fullscreenchange', onFs);
  document.addEventListener('webkitfullscreenchange', onFs);
  window.addEventListener('beforeprint', function () { if (counting()) depart('tried to print', true); });
  // A reload or closing the page is counted once, when the exam opens again: not the page hiding as it goes.
  function leaving() { unloading = true; setTimeout(function () { unloading = false; }, 3000); }
  window.addEventListener('beforeunload', leaving);
  window.addEventListener('pagehide', function () { leaving(); if (S && !S.done) keepLocal(); });
  window.addEventListener('pageshow', function () { unloading = false; });
  window.addEventListener('online', function () { if (S && !S.done && !S.finishing) schedule(200); });

  // ---------------------------------------------------------------- highlighter (reading passages)
  function inText(n) { if (!n) return null; if (n.nodeType !== 1) n = n.parentNode; return n && n.closest ? n.closest('.text') : null; }
  function passageRange() {
    var s = window.getSelection();
    if (!s || !s.rangeCount || s.isCollapsed) return null;
    var r = s.getRangeAt(0).cloneRange();
    var a1 = inText(r.startContainer), a2 = inText(r.endContainer), a = a1 || a2;
    if (!a) return null;
    if (a1 !== a) r.setStart(a, 0);
    if (a2 !== a) r.setEnd(a, a.childNodes.length);
    return r.toString().trim() ? r : null;
  }
  function wrapRange(range) {
    var root = range.commonAncestorContainer;
    if (root.nodeType === 3) root = root.parentNode;
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), t, list = [];
    while ((t = w.nextNode())) if (range.intersectsNode(t)) list.push(t);
    var sc = range.startContainer, so = range.startOffset, ec = range.endContainer, eo = range.endOffset;
    list.forEach(function (node) {
      var st = node === sc ? so : 0, en = node === ec ? eo : node.data.length;
      if (en <= st || !node.data.slice(st, en).trim()) return;
      if (en < node.data.length) node.splitText(en);
      if (st > 0) node = node.splitText(st);
      var m = document.createElement('mark'); m.className = 'hl';
      node.parentNode.insertBefore(m, node); m.appendChild(node);
    });
  }
  function unwrap(m) { var p = m.parentNode; if (!p) return; while (m.firstChild) p.insertBefore(m.firstChild, m); p.removeChild(m); p.normalize(); }
  var hlBtn = el('button', 'hlbtn', 'Highlight'); hlBtn.type = 'button'; hlBtn.hidden = true;
  document.body.appendChild(hlBtn);
  var pending = null, selT = null, pressed = 0;
  function checkSel() {
    var r = passageRange();
    if (!r || locked()) { pending = null; hlBtn.hidden = true; return; }
    pending = r;
    var rect = r.getBoundingClientRect();
    if (!rect.width && !rect.height) { var rs = r.getClientRects(); if (rs.length) rect = rs[rs.length - 1]; }
    hlBtn.hidden = false;
    var bw = hlBtn.offsetWidth, bh = hlBtn.offsetHeight, top = rect.bottom + 10;
    if (top + bh > innerHeight - 8) top = rect.top - bh - 10;
    hlBtn.style.top = Math.min(Math.max(8, top), innerHeight - bh - 8) + 'px';
    hlBtn.style.left = Math.min(Math.max(8, rect.left + rect.width / 2 - bw / 2), innerWidth - bw - 8) + 'px';
  }
  function soon(ms) { clearTimeout(selT); selT = setTimeout(checkSel, ms); }
  document.addEventListener('selectionchange', function () { soon(150); });
  document.addEventListener('mouseup', function () { soon(20); });
  document.addEventListener('touchend', function () { soon(350); });
  document.addEventListener('scroll', function () { if (!hlBtn.hidden) checkSel(); }, true);
  window.addEventListener('resize', function () { hlBtn.hidden = true; });
  function applyHL() {
    var r = pending || passageRange();
    if (!r || locked()) return;
    wrapRange(r); pending = null; hlBtn.hidden = true;
    var s = window.getSelection(); if (s) s.removeAllRanges();
  }
  function onPress(e) {
    if (e.type !== 'click') { e.preventDefault(); pressed = Date.now(); applyHL(); }
    else if (Date.now() - pressed > 600) applyHL();
  }
  function bindPress(b) {
    if (window.PointerEvent) b.addEventListener('pointerdown', onPress);
    else { b.addEventListener('mousedown', onPress); b.addEventListener('touchstart', onPress); }
    b.addEventListener('click', onPress);
  }
  bindPress(hlBtn);
  examEl.addEventListener('pointerdown', function (e) { var b = e.target.closest('.hlb'); if (b) onPress(e); });
  examEl.addEventListener('click', function (e) { var b = e.target.closest('.hlb'); if (b) onPress(e); });

  // ---------------------------------------------------------------- start
  $('#xsubmit').addEventListener('click', askSubmit);
  examEl.addEventListener('click', onClick);
  examEl.addEventListener('change', onChange);
  examEl.addEventListener('input', onInput);
  var classLine = $('#gclass');
  if (LINK_CLASS && classLine) classLine.textContent = '\u00b7 Class ' + LINK_CLASS;

  if (!API) {
    showCard('<h2>Not set up yet</h2><p>The exam server address is missing (final/config.js). Please tell your teacher.</p>');
    return;
  }
  if (!window.crypto || !crypto.subtle || !window.fetch) {
    showCard('<h2>This browser cannot open the exam</h2><p>Please use an up-to-date Chrome, Edge, Firefox or Safari, and raise your hand.</p>');
    return;
  }
  // A reload during the exam: go back to it on this computer without the PIN.
  var sess = getJ(SS, 'final:session');
  if (sess && sess.id && sess.tok) {
    showCard('<h2>Opening your exam\u2026</h2><p class="wait"><span class="spin" aria-hidden="true"></span> Please wait.</p>');
    G.id = sess.id;
    api({ a: 'resume', id: sess.id, d: DEVICE, tok: sess.tok }).then(function (r) {
      if (!r.ok) { clearSession(); return stepId(); }
      if (r.state === 'exam') return stepWelcome(r, sess.inExam ? 'reload' : 'back');
      clearSession();
      afterStart(r);
    }, function () {
      showCard('<h2>Cannot reach the exam server</h2><p>' + ERR.net + '</p><div class="btns"><button type="button" class="btn">Try again</button></div>');
      $('button', card).addEventListener('click', function () { location.reload(); });
    });
  } else stepId();
})();
