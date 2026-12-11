/**
 * Final exam server (Google Apps Script) for final/index.html (students) and teacher.html at the site root (teacher).
 *
 * It keeps one row per student in the Attempts tab: the version they were given, their answers (saved every
 * few seconds), their clock, and their score. The clock runs on this server, so the teacher can pause it,
 * and the student can carry on from another computer with the same answers and the same time left.
 *
 * Set-up, once (full steps: final/README.md):
 *   1. Make a new Google Sheet, e.g. "Final exam". Extensions > Apps Script. Replace everything in Code.gs
 *      with this file. Save.
 *   2. Choose the function "setup" in the toolbar and press Run. Allow access when asked: the script needs
 *      this spreadsheet, and to read the exam's answer file from the website. This adds the tabs Settings,
 *      Roster and Attempts.
 *   3. In the Settings tab, fill in Teacher passphrase, Exam and Exam key.
 *   4. Deploy > New deployment > Select type: Web app. Execute as: Me. Who has access: Anyone. Deploy.
 *   5. Copy the Web app URL (it ends in /exec) into final/config.js.
 * Updating the code later: paste the new file and save, then Deploy > Manage deployments > Edit (pencil)
 * > Version: New version > Deploy. This keeps the same Web app URL.
 *
 * The exam papers on the website are encrypted. This server holds the Exam key: it gives each student the key
 * to their own version only, after the PIN, and marks the answers here. The answer file on the website holds
 * only keyed hashes of the answers, which are useless without the Exam key.
 *
 * Do not sort, delete or move rows in the Attempts tab while an exam is running (use a filter view, or copy the
 * tab). Editing the Settings tab is fine; changes reach the students within half a minute.
 */

var TZ = 'Asia/Taipei';
var DEFAULT_SITE = 'https://albertcosmo.github.io/final/exams/';

// ---------- Settings tab: label, default, note
var SETTINGS = [
  ['PIN', '', 'The 6-digit PIN students type to start or to move to another computer. Blank = closed: nobody can start. Set it from the teacher page.'],
  ['Exam', 'demo', 'Which exam to give: a folder name under final/exams/ on the website.'],
  ['Exam key', '', 'The key printed when the exam was built (64 letters and digits). Keep it private.'],
  ['Minutes', '', 'Exam length in minutes. Blank = the length set in the exam itself.'],
  ['Departures allowed', '3', 'Leaving the exam page this many times submits it automatically. 0 = record only, never submit.'],
  ['Versions', '', 'Versions to hand out, e.g. A,B,C,D. Blank = every version in the exam.'],
  ['Teacher passphrase', '', 'Needed to open the teacher page. Use a long phrase that students cannot guess.'],
  ['Site', DEFAULT_SITE, 'Where the exam files are published. Leave as it is.']
];

// ---------- Attempts tab
var HEADERS = ['Exam', 'Student no.', 'Name', 'Class', 'Version',
  'Status', 'Score', 'Out of', 'Section scores', 'Started', 'Submitted', 'Time used (min)', 'Minutes allowed',
  'Computers', 'Events', 'Question results',
  'Elapsed ms', 'Running since', 'Extra ms', 'Device', 'Paused at',
  'Answered', 'Departures', 'Departure log', 'Last saved', 'Answers', 'Seq'];
var NCOLS = HEADERS.length;          // 27
var CTRL_FROM = 6, CTRL_N = 16;      // Status .. Paused at: written by start, pause, resume, submit (with the lock)
var PROG_FROM = 22, PROG_N = 6;      // Answered .. Seq: written by the student's own computer
var HIDDEN = [[17, 5], [27, 1]];     // internal columns, hidden in the Sheet

var RUN = 'in progress', PAUSED = 'paused', DONE = 'submitted';
var LATE_MS = 90000;                 // after the time is up, answers are taken for this long (slow networks)

// ======================================================================================= entry points

function doPost(e) {
  return reply(handle(parse(e && e.postData && e.postData.contents)));
}

// The pages normally POST; a browser that cannot read the answer to a POST sends the same request as ?p=.
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.p) return reply(handle(parse(p.p)));
  return ContentService.createTextOutput('Final exam server: running.').setMimeType(ContentService.MimeType.TEXT);
}

// Run this once from the editor: it makes the tabs and asks for the permissions the script needs.
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  settingsSheet(ss); rosterSheet(ss); attemptsSheet(ss);
  secret();
  try { UrlFetchApp.fetch(DEFAULT_SITE + 'demo/key.json', { muteHttpExceptions: true }); } catch (err) {}
  CacheService.getScriptCache().removeAll(['settings', 'roster']);
}

function parse(text) {
  try { var d = JSON.parse(text); return d && typeof d === 'object' ? d : {}; } catch (err) { return {}; }
}
function reply(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function ok(o) { o = o || {}; o.ok = true; return o; }
function fail(code, extra) { var o = extra || {}; o.ok = false; o.error = code; return o; }

function handle(q) {
  try {
    switch (q.a) {
      case 'check': return check(q);
      case 'start': return start(q);
      case 'begin': return begin(q);
      case 'resume': return resume(q);
      case 'sync': return sync(q);
      case 'submit': return submit(q);
      case 'teacher': return teacher(q);
    }
    return fail('bad-request');
  } catch (err) {
    return fail('server', { detail: String(err && err.message || err).slice(0, 300) });
  }
}

// ======================================================================================= students

// Step 1: is this student number allowed? (No personal details are returned before the PIN.)
function check(q) {
  var st = settings();
  var id = cleanId(q.id);
  if (!validId(id)) return fail('bad-id');
  if (!st.exam || !st.key) return fail('not-ready');
  var r = roster();
  if (r.count) return r.map[normId(id)] ? ok({ needName: false }) : fail('not-on-roster');
  return ok({ needName: true });
}

// Step 3: the PIN. Returns what to do next: 'new' (show the details to confirm), 'exam' (go on with the
// exam, on this computer or, if it was paused, moved here), 'elsewhere' (still running on another computer)
// or 'submitted'.
function start(q) {
  var st = settings();
  var id = cleanId(q.id), dev = cleanDevice(q.d);
  if (!validId(id)) return fail('bad-id');
  if (!dev) return fail('bad-request');
  if (!st.exam || !st.key) return fail('not-ready');
  var pinErr = checkPin(st, dev, q.pin);
  if (pinErr) return pinErr;
  var who = person(id, q.name, q.cls);
  if (!who) return fail('not-on-roster');
  if (!who.name) return fail('need-name');

  var tok = token(st.exam, id, dev);
  var sh = attemptsSheet();
  var a = findRow(sh, st.exam, id);
  var ex = examFile(st);
  if (!a) {
    var v = ex.versions[versionsOf(st, ex)[0]] || {};
    return ok({ state: 'new', tok: tok, id: id, name: who.name, cls: who.cls, title: ex.title || '',
                minutes: minutesOf(st, ex), sections: (v.sections || []).map(function (s) { return s.title; }),
                maxDeps: st.maxDeps });
  }
  if (a.status === DONE) return ok(doneState(a, tok));
  if (a.device !== dev) {
    if (a.status !== PAUSED) return ok({ state: 'elsewhere', tok: tok, id: a.id, name: a.name });
    // The teacher has paused it: it moves to this computer.
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      a = findRow(sh, st.exam, id);
      if (!a) return fail('gone');
      if (a.status === DONE) return ok(doneState(a, tok));
      if (a.status !== PAUSED) return ok({ state: 'elsewhere', tok: tok, id: a.id, name: a.name });
      if (a.device !== dev) {
        a.device = dev; a.pcs = (a.pcs || 1) + 1;
        a.events = addEvent(a.events, 'moved to computer ' + a.pcs);
        writeCtrl(sh, a);
      }
    } finally { lock.releaseLock(); }
    return ok(examState(a, st, ex, tok, true));
  }
  return ok(examState(a, st, ex, tok, false));
}

// After the student confirms their details: make the attempt, give a version, start the clock.
function begin(q) {
  var st = settings();
  var id = cleanId(q.id), dev = cleanDevice(q.d);
  if (!validId(id) || !dev) return fail('bad-request');
  if (q.tok !== token(st.exam, id, dev)) return fail('auth');
  var pinErr = checkPin(st, dev, q.pin);
  if (pinErr) return pinErr;
  var who = person(id, q.name, q.cls);
  if (!who) return fail('not-on-roster');
  if (!who.name) return fail('need-name');
  var ex = examFile(st), sh = attemptsSheet();

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var a;
  try {
    a = findRow(sh, st.exam, id);
    if (!a) {
      var vers = versionsOf(st, ex);
      if (!vers.length) return fail('not-ready');
      var now = Date.now();
      a = blank();
      a.exam = st.exam; a.id = id; a.name = who.name; a.cls = who.cls;
      a.ver = pickVersion(sh, st.exam, who.cls, vers);
      a.status = RUN; a.started = new Date(now); a.since = now; a.device = dev; a.pcs = 1;
      a.allowed = minutesOf(st, ex);
      a.events = addEvent('', 'started, version ' + a.ver);
      sh.appendRow(fullRow(a));
      a.row = sh.getLastRow();
      CacheService.getScriptCache().put(rowKey(st.exam, id), String(a.row), 21600);
    }
  } finally { lock.releaseLock(); }
  if (a.status === DONE) return ok(doneState(a, q.tok));
  if (a.device !== dev) return start(q);       // started meanwhile on another computer
  return ok(examState(a, st, ex, q.tok, false));
}

// A reload on the same computer: no PIN needed, the token is enough.
function resume(q) {
  var st = settings();
  var id = cleanId(q.id), dev = cleanDevice(q.d);
  if (!validId(id) || !dev) return fail('bad-request');
  if (q.tok !== token(st.exam, id, dev)) return fail('auth');
  var a = findRow(attemptsSheet(), st.exam, id);
  if (!a) return fail('gone');
  if (a.status === DONE) return ok(doneState(a, q.tok));
  if (a.device !== dev) return ok({ state: 'moved' });
  return ok(examState(a, st, examFile(st), q.tok, false));
}

// Every few seconds: save the answers (when they changed) and report the clock and any change by the teacher.
function sync(q) {
  var st = settings();
  var id = cleanId(q.id), dev = cleanDevice(q.d);
  if (!validId(id) || !dev) return fail('bad-request');
  if (q.tok !== token(st.exam, id, dev)) return fail('auth');
  var sh = attemptsSheet();
  var a = findRow(sh, st.exam, id);
  if (!a) return fail('gone');
  var now = Date.now();
  if (a.status === DONE) return ok(doneState(a, q.tok));
  if (a.device !== dev) return ok({ status: 'moved' });
  var ex = examFile(st);
  if (a.status === RUN && remainingMs(a, st, ex, now) < -LATE_MS) {
    a = lateFinish(sh, st, ex, id);
    if (!a) return fail('gone');
    if (a.status === DONE) return ok(doneState(a, q.tok));
  }

  if (q.ans && typeof q.seq === 'number' && q.seq > a.seq) {
    takeProgress(a, q);
    sh.getRange(a.row, PROG_FROM, 1, PROG_N).setValues([progValues(a)]);
  }
  // Last seen, for the teacher page. k: the page knew it was paused when it sent this, so it had nothing more to save.
  CacheService.getScriptCache().put(seenKey(st.exam, id),
    JSON.stringify({ t: now, d: dev, k: q.pz && a.status === PAUSED ? 1 : 0 }), 21600);
  var r = { status: a.status === PAUSED ? 'paused' : 'running', remaining: remainingMs(a, st, ex, now), seq: a.seq,
            maxDeps: st.maxDeps };
  if (a.status === PAUSED) r.answers = answersOf(a);
  return ok(r);
}

function submit(q) {
  var st = settings();
  var id = cleanId(q.id), dev = cleanDevice(q.d);
  if (!validId(id) || !dev) return fail('bad-request');
  if (q.tok !== token(st.exam, id, dev)) return fail('auth');
  var ex = examFile(st, q.build), sh = attemptsSheet();
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var a = findRow(sh, st.exam, id);
    if (!a) return fail('gone');
    if (a.status === DONE) return ok(doneState(a, q.tok));
    if (a.device !== dev) return fail('moved');
    if (a.status === PAUSED) return fail('paused');
    var late = a.status === RUN && remainingMs(a, st, ex, Date.now()) < -LATE_MS;
    if (q.ans && typeof q.seq === 'number' && q.seq >= a.seq && !late) takeProgress(a, q);
    finish(a, st, ex, cleanText(q.why, 60) || 'by the student');
    writeCtrl(sh, a);
    sh.getRange(a.row, PROG_FROM, 1, PROG_N).setValues([progValues(a)]);
    return ok(doneState(a, q.tok));
  } finally { lock.releaseLock(); }
}

// The time ran out long ago and the page never submitted (closed, or offline): submit with the answers saved in time.
function lateFinish(sh, st, ex, id) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var a = findRow(sh, st.exam, id);
    if (a && a.status === RUN && remainingMs(a, st, ex, Date.now()) < -LATE_MS) {
      finish(a, st, ex, 'time up, submitted by the server');
      writeCtrl(sh, a);
    }
    return a;
  } finally { lock.releaseLock(); }
}

function takeProgress(a, q) {
  var ans = cleanAnswers(q.ans);
  a.answers = JSON.stringify(ans);
  a.answered = Object.keys(ans).reduce(function (t, k) {        // by question numbers, as the student page counts
    return t + Math.min(span(k), Array.isArray(ans[k]) ? ans[k].length : span(k));
  }, 0);
  if (typeof q.deps === 'number' && q.deps >= 0) a.deps = Math.max(a.deps, Math.min(99, Math.floor(q.deps)));
  if (q.log != null) a.depLog = cleanText(q.log, 2000);
  a.saved = new Date();
  a.seq = Math.max(a.seq, q.seq);
}

function examState(a, st, ex, tok, moved) {
  return { state: 'exam', tok: tok, id: a.id, name: a.name, cls: a.cls, exam: st.exam, ver: a.ver, build: ex.build,
           pkey: hmacHex(st.key, 'paper|' + st.exam + '|' + a.ver),
           status: a.status === PAUSED ? 'paused' : 'running', remaining: remainingMs(a, st, ex, Date.now()),
           answers: answersOf(a), seq: a.seq, deps: a.deps, depLog: a.depLog, maxDeps: st.maxDeps, moved: !!moved };
}
function doneState(a, tok) {
  return { state: 'submitted', status: 'submitted', tok: tok, id: a.id, name: a.name, cls: a.cls,
           score: num(a.score), outOf: num(a.outOf), sections: parseSecs(a.secs) };
}

// ======================================================================================= marking

// The answer file holds, for every question, HMAC(answer key, "exam|version|n|answer") cut to 16 hex digits.
function grade(st, ex, ver, answers) {
  var v = ex.versions[ver];
  if (!v) throw new Error('version ' + ver + ' is not in the exam file');
  var ak = hmacHex(st.key, 'answers|' + st.exam);
  var secs = v.sections.map(function (s) { return { t: s.title, s: 0, o: 0 }; });
  var res = [];
  v.qs.forEach(function (q) {
    var m = q.m || 1, got = 0, a = answers[q.n];
    var has = function (val) { return q.h.indexOf(hmacHex(ak, st.exam + '|' + ver + '|' + q.n + '|' + val).slice(0, 16)) > -1; };
    if (q.t === 'multi') {
      var picks = uniq([].concat(a == null ? [] : a).map(function (x) { return String(x).trim(); }).filter(String));
      if (q.pick) got = Math.min(m, picks.slice(0, q.pick).filter(has).length);
      else got = picks.length && has(picks.sort().join(',')) ? m : 0;
    } else if (q.t === 'gap') {
      var s = String(a == null ? '' : a).trim();
      if (s && !(q.lim && words(s) > q.lim) && has(normText(s))) got = m;
    } else {
      var c = String(a == null ? '' : a).trim();
      if (c && has(c)) got = m;
    }
    var sec = secs[q.s] || secs[0];
    sec.s += got; sec.o += m;
    res.push(q.n + (m > 1 ? ' ' + got + '/' + m : got ? ' \u2713' : ' \u2717'));
  });
  var score = 0, outOf = 0;
  secs.forEach(function (s) { score += s.s; outOf += s.o; });
  return { score: score, outOf: outOf, secs: secs, results: res.join(', ') };
}

// Typed answers are compared after this (the build script does the same to the accepted answers).
function normText(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/[\u2010-\u2015]/g, '-')
    .replace(/[^a-z0-9' -]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '').trim().replace(/^(the|a|an) /, '');
}
function words(s) { var t = String(s).trim(); return t ? t.split(/\s+/).length : 0; }
// How many question numbers a question has: "6-7" has two.
function span(n) { var m = String(n).match(/^(\d+)-(\d+)$/); return m ? Math.max(1, m[2] - m[1] + 1) : 1; }
function uniq(a) { var o = []; a.forEach(function (x) { if (o.indexOf(x) < 0) o.push(x); }); return o; }

function finish(a, st, ex, why) {
  var now = Date.now();
  if (a.status === RUN && a.since) a.elapsed += Math.max(0, now - a.since);
  a.since = 0; a.status = DONE; a.submitted = new Date(now);
  var g = grade(st, ex, a.ver, answersOf(a));
  a.score = g.score; a.outOf = g.outOf; a.results = g.results;
  a.secs = g.secs.map(function (s) { return s.t + ' ' + s.s + '/' + s.o; }).join('; ');
  a.used = Math.round(a.elapsed / 6000) / 10;
  a.allowed = Math.round((minutesOf(st, ex) * 60000 + a.extra) / 6000) / 10;
  a.events = addEvent(a.events, 'submitted (' + why + ')');
}

function parseSecs(t) {
  return String(t || '').split('; ').map(function (x) {
    var m = x.match(/^(.*) (\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
    return m ? { title: m[1], score: +m[2], outOf: +m[3] } : null;
  }).filter(Boolean);
}

// ======================================================================================= teacher

function teacher(q) {
  var st = settings();
  if (!st.pass) return fail('no-passphrase');
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('tfail')) || 0;
  if (fails >= 10) return fail('locked');
  if (String(q.pass || '') !== st.pass) { cache.put('tfail', String(fails + 1), 600); return fail('bad-pass'); }
  // A repeated request (sent again because the first answer was lost) gets the first answer.
  var opKey = q.op && /^[a-z0-9]{8,30}$/i.test(q.op) ? 'op|' + q.op : null;
  if (opKey) { var seen = cache.get(opKey); if (seen) return JSON.parse(seen); }
  var r = teacherDo(q, st);
  if (opKey && r.ok) try { cache.put(opKey, JSON.stringify(r), 600); } catch (err) {}
  return r;
}

function teacherDo(q, st) {
  switch (q.do) {
    case 'list': return tList(st);
    case 'check':
      CacheService.getScriptCache().removeAll(['settings', 'roster', 'exam|' + st.exam]);
      return tList(settings());
    case 'pin': return tPin(q, st);
    case 'pause': case 'resume': case 'time': case 'submit': case 'reopen': case 'reset':
      return tOne(q, st);
    case 'pauseAll': case 'resumeAll': return tAll(q, st);
  }
  return fail('bad-request');
}

function tList(st) {
  var ex = null, exErr = '';
  if (!st.exam) exErr = 'No exam is set in the Settings tab.';
  else try { ex = examFile(st); } catch (err) { exErr = 'The exam "' + st.exam + '" could not be read from the website (' + String(err.message || err).slice(0, 80) + ').'; }
  var keyOk = !!(ex && st.key && hmacHex(st.key, 'check|' + st.exam).slice(0, 16) === ex.check);
  var sh = attemptsSheet(), now = Date.now();
  var list = [];
  var last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, NCOLS).getValues().forEach(function (r, i) {
    if (String(r[0]) === st.exam) list.push(rowObj(r, i + 2));
  });

  // A student whose time ran out more than 90 s ago and whose computer never submitted: submit it here.
  if (ex && keyOk) {
    var late = list.filter(function (a) { return a.status === RUN && remainingMs(a, st, ex, now) < -LATE_MS; });
    if (late.length) {
      var lock = LockService.getScriptLock();
      if (lock.tryLock(3000)) {
        try {
          late.forEach(function (a) {
            var b = findRow(sh, st.exam, normId(a.id));
            if (!b || b.status !== RUN || remainingMs(b, st, ex, Date.now()) >= -LATE_MS) return;
            finish(b, st, ex, 'time up, submitted by the server');
            writeCtrl(sh, b);
            list[list.indexOf(a)] = b;
          });
        } finally { lock.releaseLock(); }
      }
    }
  }

  var cache = CacheService.getScriptCache();
  var seen = list.length ? cache.getAll(list.map(function (a) { return seenKey(st.exam, a.id); })) : {};
  var minutes = ex ? minutesOf(st, ex) : st.minutes || 0;
  return ok({
    now: now, exam: st.exam, title: ex ? ex.title || '' : '', build: ex ? ex.build : '', exErr: exErr,
    keyOk: keyOk, keySet: !!st.key, pin: st.pin, minutes: minutes, maxDeps: st.maxDeps,
    versions: ex ? versionsOf(st, ex) : [], pinFails: Number(cache.get('pinfail|all')) || 0, roster: roster().count,
    attempts: list.map(function (a) {
      var s = seen[seenKey(st.exam, a.id)], sv = s ? JSON.parse(s) : null;
      var v = ex && ex.versions[a.ver];
      return {
        id: a.id, name: a.name, cls: a.cls, ver: a.ver, status: a.status,
        remaining: a.status === DONE || !ex ? null : remainingMs(a, st, ex, now),
        extraMin: Math.round(a.extra / 6000) / 10, deps: a.deps, depLog: a.depLog, answered: a.answered,
        total: v ? v.qs.reduce(function (t, x) { return t + span(x.n); }, 0) : null, score: num(a.score), outOf: num(a.outOf), secs: a.secs,
        seen: sv ? sv.t : null, ack: !!(a.status === PAUSED && sv && sv.k && sv.d === a.device && sv.t >= a.pausedAt),
        pcs: a.pcs, events: a.events, started: a.started instanceof Date ? a.started.getTime() : null,
        submitted: a.submitted instanceof Date ? a.submitted.getTime() : null, pausedAt: a.pausedAt || null
      };
    })
  });
}

function tPin(q, st) {
  var pin;
  if (q.pin === 'new') {
    var h = Utilities.getUuid().replace(/[^0-9a-f]/g, '');
    pin = String(parseInt(h.slice(0, 12), 16) % 1000000);
    pin = ('000000' + pin).slice(-6);
  } else if (q.pin === 'close') pin = '';
  else if (/^\d{6}$/.test(String(q.pin))) pin = String(q.pin);
  else return fail('bad-request');
  var sh = settingsSheet();
  var r = settingRow(sh, 'PIN');
  sh.getRange(r, 2).setNumberFormat('@').setValue(pin);
  var cache = CacheService.getScriptCache();
  cache.removeAll(['settings', 'pinfail|all']);
  return tList(settings());
}

function tOne(q, st) {
  var id = cleanId(q.id);
  if (!validId(id)) return fail('bad-request');
  var sh = attemptsSheet();
  var ex = q.do === 'submit' || q.do === 'reopen' || q.do === 'time' || q.do === 'resume' ? examFile(st) : null;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var a = findRow(sh, st.exam, id);
    if (!a) return fail('not-found');
    var now = Date.now();
    if (q.do === 'pause') {
      if (a.status !== RUN) return tList(st);
      if (a.since) a.elapsed += Math.max(0, now - a.since);
      a.since = 0; a.status = PAUSED; a.pausedAt = now;
      a.events = addEvent(a.events, 'paused by the teacher');
    } else if (q.do === 'resume') {
      if (a.status !== PAUSED) return tList(st);
      a.status = RUN; a.since = now;
      a.events = addEvent(a.events, 'resumed by the teacher');
    } else if (q.do === 'time') {
      if (a.status === DONE) return tList(st);
      var min = Number(q.min);
      if (!(Math.abs(min) <= 120) || !min) return fail('bad-request');
      a.extra = Math.max(-minutesOf(st, ex) * 60000, a.extra + Math.round(min * 60000));
      a.allowed = Math.round((minutesOf(st, ex) * 60000 + a.extra) / 6000) / 10;
      a.events = addEvent(a.events, (min > 0 ? '+' : '') + min + ' min by the teacher');
    } else if (q.do === 'submit') {
      if (a.status === DONE) return tList(st);
      finish(a, st, ex, 'by the teacher');
    } else if (q.do === 'reopen') {
      if (a.status !== DONE) return tList(st);
      a.status = PAUSED; a.since = 0; a.pausedAt = now; a.submitted = '';
      a.score = ''; a.outOf = ''; a.secs = ''; a.results = ''; a.used = '';
      a.events = addEvent(a.events, 'reopened by the teacher (paused)');
    } else if (q.do === 'reset') {
      // Keep the row as a record, but take it out of this exam: the student can start again from the beginning.
      sh.getRange(a.row, 1).setValue(st.exam + ' (reset ' + Utilities.formatDate(new Date(now), TZ, 'd MMM HH:mm') + ')');
      a.status = 'reset'; a.since = 0;
      a.events = addEvent(a.events, 'reset by the teacher');
      writeCtrl(sh, a);
      CacheService.getScriptCache().remove(rowKey(st.exam, normId(a.id)));
      return tList(st);
    }
    writeCtrl(sh, a);
  } finally { lock.releaseLock(); }
  return tList(st);
}

function tAll(q, st) {
  var sh = attemptsSheet();
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var last = sh.getLastRow();
    if (last < 2) return tList(st);
    var now = Date.now();
    var cls = q.cls ? String(q.cls) : '';
    sh.getRange(2, 1, last - 1, NCOLS).getValues().forEach(function (r, i) {
      if (String(r[0]) !== st.exam) return;
      var a = rowObj(r, i + 2);
      if (cls && a.cls !== cls) return;
      if (q.do === 'pauseAll' && a.status === RUN) {
        if (a.since) a.elapsed += Math.max(0, now - a.since);
        a.since = 0; a.status = PAUSED; a.pausedAt = now;
        a.events = addEvent(a.events, 'paused by the teacher (everyone)');
        writeCtrl(sh, a);
      } else if (q.do === 'resumeAll' && a.status === PAUSED) {
        a.status = RUN; a.since = now;
        a.events = addEvent(a.events, 'resumed by the teacher (everyone)');
        writeCtrl(sh, a);
      }
    });
  } finally { lock.releaseLock(); }
  return tList(st);
}

// ======================================================================================= rows

function blank() {
  return { row: 0, exam: '', id: '', name: '', cls: '', ver: '', status: '', score: '', outOf: '', secs: '',
           started: '', submitted: '', used: '', allowed: '', pcs: 1, events: '', results: '',
           elapsed: 0, since: 0, extra: 0, device: '', pausedAt: 0,
           answered: 0, deps: 0, depLog: '', saved: '', answers: '', seq: 0 };
}
function rowObj(r, n) {
  return { row: n, exam: String(r[0]), id: String(r[1]), name: String(r[2]), cls: String(r[3]), ver: String(r[4]),
           status: String(r[5]), score: r[6], outOf: r[7], secs: String(r[8]), started: r[9], submitted: r[10],
           used: r[11], allowed: r[12], pcs: num(r[13]) || 1, events: String(r[14]), results: String(r[15]),
           elapsed: num(r[16]) || 0, since: num(r[17]) || 0, extra: num(r[18]) || 0, device: String(r[19]),
           pausedAt: num(r[20]) || 0,
           answered: num(r[21]) || 0, deps: num(r[22]) || 0, depLog: String(r[23]), saved: r[24],
           answers: String(r[25]), seq: num(r[26]) || 0 };
}
function ctrlValues(a) {
  return [a.status, a.score, a.outOf, a.secs, a.started, a.submitted, a.used, a.allowed, a.pcs, a.events, a.results,
          a.elapsed, a.since || '', a.extra, a.device, a.pausedAt || ''].map(cell);
}
function progValues(a) { return [a.answered, a.deps, a.depLog, a.saved, a.answers, a.seq].map(cell); }
function fullRow(a) { return [a.exam, a.id, a.name, a.cls, a.ver].map(cell).concat(ctrlValues(a), progValues(a)); }
function writeCtrl(sh, a) { sh.getRange(a.row, CTRL_FROM, 1, CTRL_N).setValues([ctrlValues(a)]); }

// The row of one student in one exam. Its number is remembered, and checked before use, so a moved row is found again.
function findRow(sh, exam, id) {
  var want = normId(id), cache = CacheService.getScriptCache(), ck = rowKey(exam, want);
  var last = sh.getLastRow();
  var hint = Number(cache.get(ck));
  if (hint >= 2 && hint <= last) {
    var r = sh.getRange(hint, 1, 1, NCOLS).getValues()[0];
    if (String(r[0]) === exam && normId(r[1]) === want) return rowObj(r, hint);
  }
  if (last < 2) return null;
  var keys = sh.getRange(2, 1, last - 1, 2).getValues();
  for (var i = keys.length - 1; i >= 0; i--) {
    if (String(keys[i][0]) === exam && normId(keys[i][1]) === want) {
      var n = i + 2;
      cache.put(ck, String(n), 21600);
      return rowObj(sh.getRange(n, 1, 1, NCOLS).getValues()[0], n);
    }
  }
  return null;
}

// The version with the fewest students so far (in this class), chosen at random among equals.
function pickVersion(sh, exam, cls, vers) {
  var count = {};
  vers.forEach(function (v) { count[v] = 0; });
  var last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, 5).getValues().forEach(function (r) {
    if (String(r[0]) === exam && String(r[3]) === cls && count.hasOwnProperty(String(r[4]))) count[String(r[4])]++;
  });
  var least = Math.min.apply(null, vers.map(function (v) { return count[v]; }));
  var pool = vers.filter(function (v) { return count[v] === least; });
  return pool[Math.floor(Math.random() * pool.length)];
}

function remainingMs(a, st, ex, now) {
  var limit = minutesOf(st, ex) * 60000 + a.extra;
  var used = a.elapsed + (a.status === RUN && a.since ? Math.max(0, now - a.since) : 0);
  return limit - used;
}
function minutesOf(st, ex) { return st.minutes || num(ex.minutes) || 60; }
function versionsOf(st, ex) {
  var all = Object.keys(ex.versions || {}).sort();
  if (!st.versions.length) return all;
  return st.versions.filter(function (v) { return all.indexOf(v) > -1; });
}
function answersOf(a) { try { return a.answers ? JSON.parse(a.answers) : {}; } catch (err) { return {}; } }

function addEvent(log, text) {
  var line = Utilities.formatDate(new Date(), TZ, 'HH:mm:ss') + ' ' + text;
  log = log ? log + '; ' + line : line;
  return log.length > 1500 ? '\u2026' + log.slice(-1500) : log;
}

// ======================================================================================= settings, roster, exam file

function settings() {
  var cache = CacheService.getScriptCache();
  var c = cache.get('settings');
  if (c) return JSON.parse(c);
  var sh = settingsSheet(), last = sh.getLastRow(), map = {};
  if (last >= 2) sh.getRange(2, 1, last - 1, 2).getValues().forEach(function (r) {
    map[String(r[0]).trim().toLowerCase()] = r[1];
  });
  var pin = String(map['pin'] == null ? '' : map['pin']).replace(/\D/g, '');
  var maxDeps = String(map['departures allowed'] == null ? '' : map['departures allowed']).trim();
  var st = {
    pin: pin ? ('000000' + pin).slice(-6) : '',
    exam: String(map['exam'] || '').trim().toLowerCase(),
    key: String(map['exam key'] || '').trim().toLowerCase(),
    minutes: Math.max(0, Number(map['minutes']) || 0),
    maxDeps: maxDeps === '' ? 3 : Math.max(0, Math.min(99, Math.floor(Number(maxDeps) || 0))),
    versions: String(map['versions'] || '').toUpperCase().split(/[^A-Z0-9]+/).filter(String),
    pass: String(map['teacher passphrase'] || '').trim(),
    site: String(map['site'] || DEFAULT_SITE).trim() || DEFAULT_SITE
  };
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(st.exam)) st.exam = '';
  if (!/^[0-9a-f]{64}$/.test(st.key)) st.key = '';
  cache.put('settings', JSON.stringify(st), 20);
  return st;
}
function settingRow(sh, label) {
  var last = sh.getLastRow();
  var vals = last >= 1 ? sh.getRange(1, 1, last, 1).getValues() : [];
  for (var i = 0; i < vals.length; i++) if (String(vals[i][0]).trim().toLowerCase() === label.toLowerCase()) return i + 1;
  sh.appendRow([label, '', '']);
  return sh.getLastRow();
}

// Roster tab (optional): Class, Student no., Name. When it has students, only they can start, with these names.
function roster() {
  var cache = CacheService.getScriptCache();
  var c = cache.get('roster');
  if (c) return JSON.parse(c);
  var sh = rosterSheet(), last = sh.getLastRow(), map = {}, count = 0;
  if (last >= 2) sh.getRange(2, 1, last - 1, 3).getValues().forEach(function (r) {
    var id = normId(r[1]);
    if (!id) return;
    map[id] = { cls: String(r[0]).trim(), name: String(r[2]).trim() };
    count++;
  });
  var o = { count: count, map: map };
  var s = JSON.stringify(o);
  if (s.length < 90000) cache.put('roster', s, 300);
  return o;
}
function person(id, typedName, linkCls) {
  var r = roster();
  if (r.count) {
    var p = r.map[normId(id)];
    return p ? { name: p.name || id, cls: p.cls || cleanCls(linkCls) } : null;
  }
  return { name: cleanText(typedName, 80), cls: cleanCls(linkCls) };
}

// The exam's answer file (key.json) from the website, kept for 6 hours. A different build number fetches it again.
function examFile(st, build) {
  if (!st.exam) throw new Error('no exam set');
  var cache = CacheService.getScriptCache(), ck = 'exam|' + st.exam;
  var txt = cache.get(ck), d = txt ? JSON.parse(txt) : null;
  if (!d || (build && d.build !== build)) {
    var url = st.site.replace(/\/?$/, '/') + encodeURIComponent(st.exam) + '/key.json?t=' + Date.now();
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
    txt = res.getContentText();
    d = JSON.parse(txt);
    if (!d || !d.versions) throw new Error('not an exam file');
    if (txt.length < 95000) cache.put(ck, txt, 21600);
  }
  return d;
}

// ======================================================================================= PIN, tokens, keys

function checkPin(st, dev, pin) {
  var cache = CacheService.getScriptCache();
  var mine = Number(cache.get('pinfail|' + dev)) || 0, all = Number(cache.get('pinfail|all')) || 0;
  if (mine >= 8) return fail('pin-locked');
  if (all >= 100) return fail('pin-locked-all');
  if (!st.pin) return fail('closed');
  if (String(pin == null ? '' : pin) === st.pin) return null;
  cache.put('pinfail|' + dev, String(mine + 1), 600);
  cache.put('pinfail|all', String(all + 1), 600);
  return fail('bad-pin', { left: Math.max(0, 7 - mine) });
}

// Proves that this computer passed the PIN for this student. Kept by the page, never stored here.
function token(exam, id, dev) { return hmacHex(secret(), 'tok|' + exam + '|' + normId(id) + '|' + dev).slice(0, 32); }
function secret() {
  var p = PropertiesService.getScriptProperties();
  var s = p.getProperty('TOKEN_SECRET');
  if (!s) {
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      s = p.getProperty('TOKEN_SECRET');
      if (!s) { s = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); p.setProperty('TOKEN_SECRET', s); }
    } finally { lock.releaseLock(); }
  }
  return s;
}

// HMAC-SHA256 as 64 lowercase hex digits (UTF-8, as in tools/build.mjs).
function hmacHex(key, msg) {
  var b = Utilities.computeHmacSha256Signature(msg, key, Utilities.Charset.UTF_8), s = '';
  for (var i = 0; i < b.length; i++) { var v = (b[i] + 256) % 256; s += (v < 16 ? '0' : '') + v.toString(16); }
  return s;
}

// ======================================================================================= sheets

function settingsSheet(ss) {
  ss = ss || SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Settings');
  if (sh) return sh;
  sh = ss.insertSheet('Settings', 0);
  sh.getRange('B:B').setNumberFormat('@');
  sh.getRange(1, 1, 1, 3).setValues([['Setting', 'Value', 'What it does']]).setFontWeight('bold');
  sh.getRange(2, 1, SETTINGS.length, 3).setValues(SETTINGS);
  sh.setFrozenRows(1);
  sh.setColumnWidth(1, 170); sh.setColumnWidth(2, 300); sh.setColumnWidth(3, 640);
  return sh;
}
function rosterSheet(ss) {
  ss = ss || SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Roster');
  if (sh) return sh;
  sh = ss.insertSheet('Roster');
  sh.getRange('A:B').setNumberFormat('@');
  sh.getRange(1, 1, 1, 3).setValues([['Class', 'Student no.', 'Name']]).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.setColumnWidth(3, 220);
  return sh;
}
function attemptsSheet(ss) {
  ss = ss || SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Attempts');
  if (sh) return sh;
  sh = ss.insertSheet('Attempts');
  sh.getRange('A:E').setNumberFormat('@');
  sh.getRange(1, 1, 1, NCOLS).setValues([HEADERS]).setFontWeight('bold');
  sh.setFrozenRows(1);
  HIDDEN.forEach(function (h) { sh.hideColumns(h[0], h[1]); });
  return sh;
}

// ======================================================================================= small helpers

function rowKey(exam, id) { return 'row|' + exam + '|' + normId(id); }
function seenKey(exam, id) { return 'seen|' + exam + '|' + normId(id); }
function cleanId(v) { return String(v == null ? '' : v).replace(/\s+/g, '').toUpperCase().slice(0, 30); }
function validId(id) { return /^[A-Z0-9-]{3,20}$/.test(id); }
// Student numbers may differ in spaces, letter case or (when the Sheet stored a number) leading zeros.
function normId(v) {
  var s = String(v === null || v === undefined ? '' : v).replace(/\s+/g, '').toUpperCase();
  return /^\d+$/.test(s) ? (s.replace(/^0+/, '') || '0') : s;
}
function cleanDevice(v) { v = String(v == null ? '' : v); return /^[a-z0-9]{12,40}$/.test(v) ? v : ''; }
function cleanCls(v) { return String(v == null ? '' : v).replace(/[^A-Za-z0-9-]/g, '').slice(0, 20); }
function cleanText(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }
function num(v) { return (typeof v === 'number' && isFinite(v)) ? v : null; }

// The student's answers: { "1": "B", "2": ["A", "C"], "7": "lazy" }.
function cleanAnswers(a) {
  var o = {};
  if (!a || typeof a !== 'object') return o;
  Object.keys(a).slice(0, 200).forEach(function (k) {
    if (!/^\d{1,3}(-\d{1,3})?$/.test(k)) return;
    var v = a[k];
    if (Array.isArray(v)) { v = v.slice(0, 10).map(function (x) { return String(x).slice(0, 12); }); if (v.length) o[k] = v; }
    else if (v !== null && v !== undefined && String(v).trim() !== '') o[k] = String(v).slice(0, 80);
  });
  return o;
}

// Plain text only in the Sheet: stop text being read as a formula.
function cell(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date || typeof v === 'number') return v;
  v = String(v);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}
