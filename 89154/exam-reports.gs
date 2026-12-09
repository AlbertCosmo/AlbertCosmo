/**
 * Exam mode reports: receives reports from the reading quiz pages and writes them to this Google Sheet.
 *
 * Set-up (once):
 *   1. Open the "Exam mode reports" sheet in Google Drive.
 *   2. Extensions > Apps Script. Delete everything in Code.gs and paste this file. Save.
 *   3. Deploy > New deployment > Select type: Web app.
 *        Execute as: Me.   Who has access: Anyone.   Deploy, then allow access.
 *   4. Copy the Web app URL (it ends in /exec) and put it in EXAM_REPORT_URL in exam-mode.js.
 *
 * Updating the code later: paste the new file and save, then Deploy > Manage deployments > Edit (pencil)
 * > Version: New version > Deploy. This keeps the same Web app URL. ("New deployment" would make a new
 * URL, and the quiz and review pages would still be sending to the old one.)
 *
 * Review lookups (doGet with ?id=): the review page (review/index.html) asks for one student number and
 * the quiz titles it shows, and gets back only that student's submitted attempts at those quizzes:
 * class, test, passage, score, submit time, per-question results and the answers chosen. It never
 * returns names, devices or departure logs.
 *
 * One row per attempt (identified by Session). The row is created when the student starts,
 * updated each time they leave the page, and completed when the quiz is submitted.
 * Started and Submitted are stamped with Google's clock when those reports arrive, so a wrong
 * clock on the student's device does not matter. (If the "started" report is lost, the device's
 * start time is used instead.)
 */

var HEADERS = ['Last update', 'Status', 'Class', 'Test', 'Passage', 'Student name', 'Student no.', 'Score', 'Out of',
               'Departures', 'Time away (s)', 'Auto-submitted', 'Started', 'Submitted', 'Departure log',
               'Question results', 'Device', 'Session', 'Update no.', 'Answers'];
var STARTED_COL = 13, SUBMITTED_COL = 14, SESSION_COL = 18, SEQ_COL = 19, ANSWERS_COL = 20;
// Columns read by review lookups (1-based).
var STATUS_COL = 2, CLASS_COL = 3, TEST_COL = 4, PASSAGE_COL = 5, ID_COL = 7, SCORE_COL = 8, OUTOF_COL = 9,
    AUTO_COL = 12, RESULTS_COL = 16;

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var d = JSON.parse(e.postData.contents);
    if (!d || typeof d.session !== 'string' || !/^[a-z0-9]{8,40}$/i.test(d.session)) return out('bad request');

    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    if (sheet.getLastRow() === 0) sheet.appendRow(HEADERS);
    else if (sheet.getRange(1, ANSWERS_COL).getValue() !== HEADERS[ANSWERS_COL - 1]) {
      sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);   // a sheet made before the Answers column
    }

    var now = new Date();
    var row = [
      now, d.status, d.cls, d.test, d.passage, d.name, d.id, num(d.score), num(d.outOf),
      num(d.departures), num(d.awaySec), d.auto ? 'yes' : '',
      d.status === 'started' ? now : time(d.started),
      d.status === 'submitted' ? now : '',
      d.log, d.results, d.device, d.session, num(d.seq), answers(d.answers)
    ].map(clean);

    var n = sheet.getLastRow() - 1, at = -1;
    if (n > 0) {
      var ids = sheet.getRange(2, SESSION_COL, n, 1).getValues();
      for (var i = ids.length - 1; i >= 0; i--) if (ids[i][0] === d.session) { at = i + 2; break; }
    }
    if (at > 0) {
      // updates can arrive out of order: keep the newest, and never undo a submission
      var cur = sheet.getRange(at, 1, 1, SEQ_COL).getValues()[0];
      if (cur[1] === 'submitted' && d.status !== 'submitted') return out('ok');
      if (typeof cur[SEQ_COL - 1] === 'number' && typeof d.seq === 'number' && cur[SEQ_COL - 1] >= d.seq) return out('ok');
      // keep the first recorded start and submit times
      if (cur[STARTED_COL - 1] instanceof Date) row[STARTED_COL - 1] = cur[STARTED_COL - 1];
      if (cur[SUBMITTED_COL - 1] instanceof Date) row[SUBMITTED_COL - 1] = cur[SUBMITTED_COL - 1];
      sheet.getRange(at, 1, 1, row.length).setValues([row]);
    } else {
      sheet.appendRow(row);
    }
    return out('ok');
  } catch (err) {
    return out('error');
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.id === undefined) return out('Exam mode reports: the receiver is running.');
  try {
    return json(lookup(p.id, p.tests));
  } catch (err) {
    return json({ ok: false, error: 'error' });
  }
}

// One student's submitted attempts at the quizzes named in `tests` (titles separated by "|").
function lookup(id, tests) {
  var want = normId(id);
  if (!/^[A-Z0-9-]{3,20}$/.test(want)) return { ok: false, error: 'bad id' };
  var titles = {};
  String(tests || '').slice(0, 2000).split('|').forEach(function (t) { t = t.trim(); if (t) titles[t] = true; });

  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  var last = sheet.getLastRow();
  var found = [];
  if (last >= 2) {
    var rows = sheet.getRange(2, 1, last - 1, Math.max(sheet.getLastColumn(), ANSWERS_COL)).getValues();
    rows.forEach(function (r) {
      if (r[STATUS_COL - 1] !== 'submitted' || normId(r[ID_COL - 1]) !== want) return;
      var test = String(r[TEST_COL - 1]);
      if (!titles[test]) return;
      var sub = r[SUBMITTED_COL - 1], ans = null;
      try { ans = r[ANSWERS_COL - 1] ? JSON.parse(String(r[ANSWERS_COL - 1])) : null; } catch (err) { ans = null; }
      found.push({
        cls: String(r[CLASS_COL - 1]), test: test, passage: String(r[PASSAGE_COL - 1]),
        score: num(r[SCORE_COL - 1]), outOf: num(r[OUTOF_COL - 1]), auto: r[AUTO_COL - 1] === 'yes',
        submitted: sub instanceof Date ? sub.getTime() : null,
        results: String(r[RESULTS_COL - 1] || ''), answers: ans
      });
    });
  }
  return { ok: true, attempts: found };
}

// Student numbers as typed may differ in spaces, letter case or (when the Sheet stored a number) leading zeros.
function normId(v) {
  var s = String(v === null || v === undefined ? '' : v).replace(/\s+/g, '').toUpperCase();
  return /^\d+$/.test(s) ? (s.replace(/^0+/, '') || '0') : s;
}

// The student's answers, kept as JSON text: { "1": "B", "2": ["A", "C"], "7": "lazy" }.
function answers(a) {
  if (!a || typeof a !== 'object') return '';
  var o = {};
  Object.keys(a).slice(0, 60).forEach(function (k) {
    if (!/^\d{1,3}$/.test(k)) return;
    var v = a[k];
    if (Array.isArray(v)) o[k] = v.slice(0, 8).map(function (x) { return String(x).slice(0, 12); });
    else if (v !== null && v !== undefined) o[k] = String(v).slice(0, 60);
  });
  return { text: JSON.stringify(o) };
}

function out(s) { return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.TEXT); }
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function num(v) { return (typeof v === 'number' && isFinite(v)) ? v : ''; }
function time(t) { return (typeof t === 'number' && t > 0) ? new Date(t) : ''; }
// Plain text only: cap the length, and stop text being read as a spreadsheet formula.
function clean(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date || typeof v === 'number') return v;
  if (typeof v === 'object' && typeof v.text === 'string') return v.text.slice(0, 6000);   // answers (JSON)
  v = String(v).slice(0, 2000);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}
