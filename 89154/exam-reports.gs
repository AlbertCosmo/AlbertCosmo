/**
 * Exam mode reports: receives reports from the reading quiz pages and writes them to this Google Sheet,
 * and shows students their own submitted answers on the My quiz answers page (my-answers/).
 *
 * Set-up (once):
 *   1. Open the "Exam mode reports" sheet in Google Drive.
 *   2. Extensions > Apps Script. Delete everything in Code.gs and paste this file. Save.
 *   3. Deploy > New deployment > Select type: Web app.
 *        Execute as: Me.   Who has access: Anyone.   Deploy, then allow access.
 *   4. Copy the Web app URL (it ends in /exec) and put it in EXAM_REPORT_URL in exam-mode.js.
 *
 * Updating this file later (keeps the same Web app URL, so exam-mode.js needs no change):
 *   paste the new version into Code.gs and save, then Deploy > Manage deployments > the pencil (Edit) >
 *   Version: New version > Deploy. (Deploy > New deployment would make a new URL.)
 *
 * One row per attempt (identified by Session). The row is created when the student starts,
 * updated each time they leave the page, and completed when the quiz is submitted.
 * Started and Submitted are stamped with Google's clock when those reports arrive, so a wrong
 * clock on the student's device does not matter. (If the "started" report is lost, the device's
 * start time is used instead.)
 *
 * Answers: what the student chose or typed for each question, as {"passage": {"question": answer}},
 * e.g. {"1":{"1":"B","2":["A","C"],"8":"curve"}}. An empty answer ("") means no answer.
 * Answer code: shown to the student with their result. The quizzes a student takes one after another
 * on the same device share one code. A student who has lost it can be told it from this sheet.
 *
 * My quiz answers asks this Web app (GET ?action=answers&id=<student no.>&code=<answer code>) for the
 * submitted attempts that have BOTH that student number and that answer code, and nothing else.
 */

var HEADERS = ['Last update', 'Status', 'Class', 'Test', 'Passage', 'Student name', 'Student no.', 'Score', 'Out of',
               'Departures', 'Time away (s)', 'Auto-submitted', 'Started', 'Submitted', 'Departure log',
               'Question results', 'Device', 'Session', 'Update no.', 'Answers', 'Answer code', 'Page'];
var STATUS_COL = 2, CLASS_COL = 3, TEST_COL = 4, PASSAGE_COL = 5, NAME_COL = 6, ID_COL = 7, SCORE_COL = 8,
    OUTOF_COL = 9, SUBMITTED_COL = 14, STARTED_COL = 13, SESSION_COL = 18, SEQ_COL = 19,
    ANSWERS_COL = 20, CODE_COL = 21, PAGE_COL = 22;
var CODE_RE = /^[A-Z][A-Z2-9]{7}$/;

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var d = JSON.parse(e.postData.contents);
    if (!d || typeof d.session !== 'string' || !/^[a-z0-9]{8,40}$/i.test(d.session)) return out('bad request');

    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    if (sheet.getLastRow() === 0) sheet.appendRow(HEADERS);
    else if (sheet.getRange(1, ANSWERS_COL).getValue() === '') {
      // a sheet made by the first version of this script: add the new column headings
      sheet.getRange(1, ANSWERS_COL, 1, HEADERS.length - ANSWERS_COL + 1).setValues([HEADERS.slice(ANSWERS_COL - 1)]);
    }

    var now = new Date();
    var row = [
      now, d.status, d.cls, d.test, d.passage, d.name, d.id, num(d.score), num(d.outOf),
      num(d.departures), num(d.awaySec), d.auto ? 'yes' : '',
      d.status === 'started' ? now : time(d.started),
      d.status === 'submitted' ? now : '',
      d.log, d.results, d.device, d.session, num(d.seq)
    ].map(clean);
    // The leading ' keeps the code as text (a code is never read as a number or a date).
    var code = typeof d.code === 'string' && CODE_RE.test(d.code) ? "'" + d.code : '';
    row.push(answersText(d.answers), code, clean(d.page));

    var n = sheet.getLastRow() - 1, at = -1;
    if (n > 0) {
      var ids = sheet.getRange(2, SESSION_COL, n, 1).getValues();
      for (var i = ids.length - 1; i >= 0; i--) if (ids[i][0] === d.session) { at = i + 2; break; }
    }
    if (at > 0) {
      // updates can arrive out of order: keep the newest, and never undo a submission
      var cur = sheet.getRange(at, 1, 1, SEQ_COL).getValues()[0];
      if (cur[STATUS_COL - 1] === 'submitted' && d.status !== 'submitted') return out('ok');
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
  if (p.action === 'answers') return answers(p.id, p.code);
  return out('Exam mode reports: the receiver is running.');
}

// The submitted attempts with this student number AND this answer code, newest first.
function answers(id, code) {
  id = normId(id); code = normCode(code);
  if (!id || !CODE_RE.test(code)) return json({ ok: false, error: 'bad request' });
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  var n = sheet.getLastRow() - 1, list = [];
  if (n > 0 && sheet.getLastColumn() >= PAGE_COL) {
    var rows = sheet.getRange(2, 1, n, PAGE_COL).getValues();
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r[STATUS_COL - 1] !== 'submitted' || normCode(r[CODE_COL - 1]) !== code || normId(r[ID_COL - 1]) !== id) continue;
      var ans = null;
      try { ans = JSON.parse(r[ANSWERS_COL - 1]); } catch (err) {}
      if (!ans || typeof ans !== 'object') continue;
      var sub = r[SUBMITTED_COL - 1];
      list.push({
        test: String(r[TEST_COL - 1]), passage: String(r[PASSAGE_COL - 1]), cls: String(r[CLASS_COL - 1]),
        name: String(r[NAME_COL - 1]), id: String(r[ID_COL - 1]),
        score: numOrNull(r[SCORE_COL - 1]), outOf: numOrNull(r[OUTOF_COL - 1]),
        submitted: sub instanceof Date ? sub.getTime() : null,
        page: String(r[PAGE_COL - 1]), answers: ans
      });
    }
  }
  list.sort(function (a, b) { return (b.submitted || 0) - (a.submitted || 0); });
  return json({ ok: true, attempts: list });
}

function out(s) { return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.TEXT); }
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function num(v) { return (typeof v === 'number' && isFinite(v)) ? v : ''; }
function numOrNull(v) { return (typeof v === 'number' && isFinite(v)) ? v : null; }
function time(t) { return (typeof t === 'number' && t > 0) ? new Date(t) : ''; }
// Plain text only: cap the length, and stop text being read as a spreadsheet formula.
function clean(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date || typeof v === 'number') return v;
  v = String(v).slice(0, 2000);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}
// The answers as JSON text, or nothing if they are missing or too long for a cell (50,000 characters).
function answersText(a) {
  if (!a || typeof a !== 'object') return '';
  var s = JSON.stringify(a);
  return s.length <= 45000 ? s : '';
}
// Student numbers as typed: case, spaces, dashes and leading zeros do not matter
// (the sheet stores a number like 01234567 as 1234567). The same rule as in exam-mode.js.
function normId(v) {
  var s = String(v === null || v === undefined ? '' : v).toUpperCase().replace(/[\s\-_.]/g, '');
  return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : s;
}
function normCode(v) { return String(v === null || v === undefined ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
