/* Tests of the exam server (final-exam.gs) on the stand-in services, without a browser.
 *   node final/tools/test/api.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FINAL, KEY_DEMO, KEY_TYPES, tempDir, build, typesSource, makeGas, answerSheet, score } from './util.mjs';

const tmp = tempDir('final-api');
const exams = join(tmp, 'exams');
const DEMO_SRC = join(FINAL, 'tools', 'demo', 'exam.json');
build(DEMO_SRC, exams, KEY_DEMO);
const TYPES_SRC = typesSource(tmp);
build(TYPES_SRC, exams, KEY_TYPES);
const SHEET = answerSheet(DEMO_SRC), TSHEET = answerSheet(TYPES_SRC);

const gas = makeGas(exams);
const PASS = 'a long teacher phrase';
const T = (what, extra = {}) => gas.post({ a: 'teacher', pass: PASS, do: what, ...extra });
const dev = (n) => ('dev' + n + 'xxxxxxxxxxxxxxxxxxxx').slice(0, 20);
let PIN = '';

// A student through the steps: start (PIN) and begin. Returns the begin answer.
function enter(id, d, extra = {}) {
  const s = gas.post({ a: 'start', id, pin: PIN, d, ...extra });
  assert.equal(s.ok, true, JSON.stringify(s));
  if (s.state !== 'new') return s;
  const b = gas.post({ a: 'begin', id, pin: PIN, d, tok: s.tok, ...extra });
  assert.equal(b.ok, true, JSON.stringify(b));
  b.d = d;
  return b;
}
const answersFor = (sheet, kind) => Object.fromEntries(Object.entries(sheet).map(([k, q]) => [k, q[kind]]));
const row = (id) => gas.sheet('Attempts').records().filter((r) => String(r['Student no.']) === String(id)).pop();

test('final exam server', async (t) => {
  await t.test('setup and settings', () => {
    gas.setup();
    assert.ok(gas.sheet('Settings') && gas.sheet('Roster') && gas.sheet('Attempts'));
    assert.equal(gas.post({ a: 'check', id: '410000001' }).error, 'not-ready');      // no key yet
    gas.setSetting('Exam key', KEY_DEMO);
    assert.equal(T('list').error, 'no-passphrase');
    gas.setSetting('Teacher passphrase', PASS);
    assert.equal(gas.post({ a: 'teacher', pass: 'wrong', do: 'list' }).error, 'bad-pass');
    const l = T('list');
    assert.equal(l.ok, true);
    assert.equal(l.exam, 'demo');
    assert.equal(l.keyOk, true);
    assert.deepEqual(l.versions, ['A', 'B', 'C', 'D']);
    assert.equal(l.minutes, 30);
    assert.equal(l.pin, '');
    assert.equal(l.maxDeps, 3);
    assert.match(gas.get({}), /running/);
  });

  await t.test('PIN: closed, new, wrong, lock-out', () => {
    assert.equal(gas.post({ a: 'check', id: '410000001' }).needName, true);
    assert.equal(gas.post({ a: 'check', id: 'x' }).error, 'bad-id');
    assert.equal(gas.post({ a: 'start', id: '410000001', pin: '123456', d: dev(1), name: 'Amy' }).error, 'closed');
    const p = T('pin', { pin: 'new', op: 'op00000001' });
    assert.match(p.pin, /^\d{6}$/);
    PIN = p.pin;
    assert.equal(T('pin', { pin: 'new', op: 'op00000001' }).pin, PIN, 'a repeated request gets the first answer');
    const wrong = String((Number(PIN) + 1) % 1000000).padStart(6, '0');
    const w = gas.post({ a: 'start', id: '410000001', pin: wrong, d: dev(99), name: 'Amy' });
    assert.equal(w.error, 'bad-pin');
    assert.equal(w.left, 7);
    for (let i = 0; i < 7; i++) gas.post({ a: 'start', id: '410000001', pin: wrong, d: dev(99), name: 'Amy' });
    assert.equal(gas.post({ a: 'start', id: '410000001', pin: PIN, d: dev(99), name: 'Amy' }).error, 'pin-locked');
    assert.equal(T('list').pinFails, 8);
    assert.equal(gas.post({ a: 'start', id: '410000001', pin: PIN, d: dev(1) }).error, 'need-name');
  });

  await t.test('four students in a class get four different versions; all right = full marks', () => {
    const vers = new Set();
    for (let i = 1; i <= 4; i++) {
      const b = enter('41000000' + i, dev(i), { name: 'Student ' + i, cls: '84202' });
      assert.equal(b.state, 'exam');
      assert.equal(b.status, 'running');
      assert.match(b.pkey, /^[0-9a-f]{64}$/);
      assert.ok(b.remaining > 29.9 * 60000 && b.remaining <= 30 * 60000, String(b.remaining));
      vers.add(b.ver);
      const ans = answersFor(SHEET[b.ver], 'right');
      const s = gas.post({ a: 'sync', id: '41000000' + i, d: dev(i), tok: b.tok, seq: 1, ans, deps: 0, log: '' });
      assert.equal(s.ok, true);
      assert.equal(s.seq, 1);
      const r = gas.post({ a: 'submit', id: '41000000' + i, d: dev(i), tok: b.tok, seq: 2, ans, deps: 0, log: '', why: 'by the student' });
      assert.equal(r.state, 'submitted');
      assert.equal(r.score, 20, `version ${b.ver}`);
      assert.equal(r.outOf, 20);
      assert.deepEqual(r.sections.map((x) => [x.title, x.score, x.outOf]), [['Reading', 10, 10], ['Listening', 10, 10]]);
    }
    assert.equal(vers.size, 4);
    const rw = row('410000001');
    assert.equal(rw.Status, 'submitted');
    assert.equal(rw['Out of'], 20);
    assert.match(rw['Question results'], /^1 ✓, 2 ✓/);
  });

  await t.test('all wrong = 0; typed answers are compared loosely; word limits count', () => {
    for (let i = 5; i <= 8; i++) {
      const b = enter('41000000' + i, dev(i), { name: 'Student ' + i, cls: '84202' });
      const r = gas.post({ a: 'submit', id: '41000000' + i, d: dev(i), tok: b.tok, seq: 1, ans: answersFor(SHEET[b.ver], 'wrong'), why: 'x' });
      assert.equal(r.score, 0, `version ${b.ver}`);
    }
    // Version A, question 7: "smartphone" (one word).
    const id = '410000020';
    let b;
    for (let i = 0; i < 6; i++) {           // start students in a new class until one gets version A
      b = enter(id + i, dev(20 + i), { name: 'G' + i, cls: 'G1' });
      if (b.ver === 'A') break;
    }
    assert.equal(b.ver, 'A');
    // Words over the limit are wrong, as in the quizzes: "the stylists" is two words.
    const ans = { 7: '  SMARTPHONE ', 8: 'Selfie', 9: 'the stylists', 10: '‘unfollow’' };
    const r = gas.post({ a: 'submit', id: b.id, d: b.d, tok: b.tok, seq: 1, ans, why: 'x' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.score, 3, row(b.id)['Question results']);
    assert.match(row(b.id)['Question results'], /7 ✓, 8 ✓, 9 ✗, 10 ✓/);
  });

  await t.test('pause, move to another computer, resume', () => {
    const id = '410000011';
    const b = enter(id, dev(11), { name: 'Mover', cls: '84202' });
    const ans1 = { 1: 'B', 2: 'C' };
    gas.post({ a: 'sync', id, d: dev(11), tok: b.tok, seq: 1, ans: ans1, deps: 1, log: '10:00:00 switched tab or app (3 s)' });
    assert.equal(gas.post({ a: 'start', id, pin: PIN, d: dev(12), name: 'Mover' }).state, 'elsewhere');
    let l = T('pause', { id, op: 'op00000002' });
    let a = l.attempts.find((x) => x.id === id);
    assert.equal(a.status, 'paused');
    assert.equal(a.ack, false);
    // The old computer saves once more while paused, then the teacher sees "answers saved".
    const ans2 = { 1: 'B', 2: 'C', 3: 'FALSE' };
    const s = gas.post({ a: 'sync', id, d: dev(11), tok: b.tok, seq: 2, ans: ans2, deps: 1, log: '10:00:00 switched tab or app (3 s)' });
    assert.equal(s.status, 'paused');
    assert.deepEqual(s.answers, ans2);
    assert.equal(T('list').attempts.find((x) => x.id === id).ack, false, 'that page did not know yet that it was paused');
    gas.post({ a: 'sync', id, d: dev(11), tok: b.tok, pz: 1 });
    a = T('list').attempts.find((x) => x.id === id);
    assert.equal(a.ack, true);
    assert.equal(a.answered, 3);
    const left = a.remaining;
    // The new computer: PIN, then the exam moves here, paused, with the answers.
    const m = gas.post({ a: 'start', id, pin: PIN, d: dev(12), name: 'Mover' });
    assert.equal(m.state, 'exam');
    assert.equal(m.moved, true);
    assert.equal(m.status, 'paused');
    assert.deepEqual(m.answers, ans2);
    assert.equal(m.ver, b.ver);
    assert.equal(m.deps, 1);
    assert.match(m.depLog, /switched tab/);
    assert.ok(Math.abs(m.remaining - left) < 50);
    assert.equal(gas.post({ a: 'sync', id, d: dev(11), tok: b.tok }).status, 'moved');
    assert.equal(gas.post({ a: 'resume', id, d: dev(11), tok: b.tok }).state, 'moved');
    assert.equal(gas.post({ a: 'submit', id, d: dev(11), tok: b.tok, seq: 9, ans: {} }).error, 'moved');
    // A paused exam cannot be submitted by the student.
    assert.equal(gas.post({ a: 'submit', id, d: dev(12), tok: m.tok, seq: 3, ans: ans2 }).error, 'paused');
    l = T('resume', { id, op: 'op00000003' });
    a = l.attempts.find((x) => x.id === id);
    assert.equal(a.status, 'in progress');
    assert.equal(a.pcs, 2);
    assert.match(a.events, /paused by the teacher.*moved to computer 2.*resumed by the teacher/);
    const s2 = gas.post({ a: 'sync', id, d: dev(12), tok: m.tok });
    assert.equal(s2.status, 'running');
    const r = gas.post({ a: 'submit', id, d: dev(12), tok: m.tok, seq: 3, ans: ans2, deps: 1, log: 'x' });
    assert.equal(r.state, 'submitted');
    assert.equal(r.score, score(SHEET[b.ver], ans2));
    assert.equal(row(id).Computers, 2);
  });

  await t.test('reload: resume with the token only, on the same computer', () => {
    const id = '410000012';
    const b = enter(id, dev(13), { name: 'Reloader', cls: '84202' });
    const r = gas.post({ a: 'resume', id, d: dev(13), tok: b.tok });
    assert.equal(r.state, 'exam');
    assert.equal(gas.post({ a: 'resume', id, d: dev(14), tok: b.tok }).error, 'auth');
    assert.equal(gas.post({ a: 'sync', id, d: dev(13), tok: 'x'.repeat(32) }).error, 'auth');
    // An older save never overwrites a newer one.
    gas.post({ a: 'sync', id, d: dev(13), tok: b.tok, seq: 5, ans: { 1: 'A' } });
    gas.post({ a: 'sync', id, d: dev(13), tok: b.tok, seq: 4, ans: { 1: 'B' } });
    assert.equal(gas.post({ a: 'resume', id, d: dev(13), tok: b.tok }).answers[1], 'A');
  });

  await t.test('extra time, teacher submit, reopen, reset', () => {
    const id = '410000012';
    let a = T('list').attempts.find((x) => x.id === id);
    const before = a.remaining;
    a = T('time', { id, min: 5, op: 'op00000004' }).attempts.find((x) => x.id === id);
    assert.ok(a.remaining - before > 4.9 * 60000);
    assert.equal(a.extraMin, 5);
    assert.equal(T('time', { id, min: 500, op: 'op00000005' }).error, 'bad-request');
    a = T('submit', { id, op: 'op00000006' }).attempts.find((x) => x.id === id);
    assert.equal(a.status, 'submitted');
    assert.equal(a.score, 0);
    assert.match(a.events, /submitted \(by the teacher\)/);
    // Reopen: paused, the same computer goes on without starting again.
    a = T('reopen', { id, op: 'op00000007' }).attempts.find((x) => x.id === id);
    assert.equal(a.status, 'paused');
    assert.equal(a.score, null);
    const s = gas.post({ a: 'start', id, pin: PIN, d: dev(13), name: 'Reloader' });
    assert.equal(s.state, 'exam');
    assert.equal(s.status, 'paused');
    T('resume', { id, op: 'op00000008' });
    const r = gas.post({ a: 'submit', id, d: dev(13), tok: s.tok, seq: 6, ans: { 1: 'B' } });
    assert.equal(r.state, 'submitted');
    // Reset: the old row is kept but renamed; the student starts again.
    const l = T('reset', { id, op: 'op00000009' });
    assert.equal(l.attempts.find((x) => x.id === id), undefined);
    assert.match(row(id).Exam, /^demo \(reset /);
    assert.equal(gas.post({ a: 'resume', id, d: dev(13), tok: s.tok }).error, 'gone');
    const n = gas.post({ a: 'start', id, pin: PIN, d: dev(13), name: 'Reloader' });
    assert.equal(n.state, 'new');
    const b = gas.post({ a: 'begin', id, pin: PIN, d: dev(13), tok: n.tok, name: 'Reloader', cls: '84202' });
    assert.equal(b.state, 'exam');
    assert.deepEqual(b.answers, {});
  });

  await t.test('pause everyone and resume everyone, by class', () => {
    enter('410000031', dev(31), { name: 'P1', cls: '89154' });
    enter('410000032', dev(32), { name: 'P2', cls: '89154' });
    let l = T('pauseAll', { cls: '89154', op: 'op00000010' });
    const st = (id) => l.attempts.find((x) => x.id === id).status;
    assert.equal(st('410000031'), 'paused');
    assert.equal(st('410000032'), 'paused');
    assert.equal(st('410000012'), 'in progress', 'other classes are not paused');
    l = T('resumeAll', { op: 'op00000011' });
    assert.equal(st('410000031'), 'in progress');
  });

  await t.test('roster: only listed students, names from the roster', () => {
    gas.setRoster([['84202', '0410000099', 'Roster Name'], ['84202', 'b12345', 'Letter Id']]);
    assert.equal(gas.post({ a: 'check', id: '410000098' }).error, 'not-on-roster');
    assert.equal(gas.post({ a: 'check', id: '410000099' }).needName, false);
    assert.equal(gas.post({ a: 'check', id: ' B12345 ' }).needName, false);
    const s = gas.post({ a: 'start', id: '0410000099', pin: PIN, d: dev(40) });
    assert.equal(s.state, 'new');
    assert.equal(s.name, 'Roster Name');
    assert.equal(s.cls, '84202');
    assert.deepEqual(s.sections, ['Reading', 'Listening']);
    assert.equal(T('list').roster, 2);
    gas.setRoster([]);
  });

  await t.test('GET instead of POST gives the same answers', () => {
    const r = JSON.parse(gas.get({ p: JSON.stringify({ a: 'check', id: '410000077' }) }));
    assert.equal(r.ok, true);
    assert.equal(JSON.parse(gas.get({ p: 'not json' })).error, 'bad-request');
  });

  await t.test('every question type is marked right', () => {
    gas.setSetting('Exam', 'typetest');
    gas.setSetting('Exam key', KEY_TYPES);
    const l = T('check', { op: 'op00000012' });
    assert.equal(l.keyOk, true, l.exErr);
    assert.equal(l.minutes, 20);
    const seen = {};
    for (let i = 1; i <= 2; i++) {
      const id = 'T00' + i;
      const b = enter(id, dev(50 + i), { name: 'Types ' + i, cls: 'T' });
      seen[b.ver] = true;
      const right = answersFor(TSHEET[b.ver], 'right');
      const r = gas.post({ a: 'submit', id, d: dev(50 + i), tok: b.tok, seq: 1, ans: right });
      assert.equal(r.score, 15, `version ${b.ver}: ${row(id)['Question results']}`);
      assert.deepEqual(r.sections.map((x) => x.outOf), [11, 4]);
    }
    assert.deepEqual(Object.keys(seen).sort(), ['A', 'B']);
    // Partial and loose answers.
    const id = 'T003';
    const b = enter(id, dev(53), { name: 'Types 3', cls: 'T' });
    const ans = {
      1: b.ver === 'A' ? 'YES' : 'NO',   // 1
      '6-7': ['B', 'C'],                 // 1 of 2
      8: ['A', 'B', 'C'],                // 0: one too many
      9: 'the  Cafe',                    // 1
      10: 'Ice Age',                     // 1
      11: 'banana ',                     // 1
      13: 'C'                            // 2
    };
    const r = gas.post({ a: 'submit', id, d: dev(53), tok: b.tok, seq: 1, ans });
    assert.equal(r.score, 7, row(id)['Question results']);
    assert.match(row(id)['Question results'], /6-7 1\/2/);
    gas.setSetting('Exam', 'demo');
    gas.setSetting('Exam key', KEY_DEMO);
    T('check', { op: 'op00000013' });
  });

  await t.test('time up: late answers are refused, and the server submits', () => {
    const id = '410000041';
    const b = enter(id, dev(41), { name: 'Late', cls: 'L' });
    gas.post({ a: 'sync', id, d: dev(41), tok: b.tok, seq: 1, ans: { 1: SHEET[b.ver][1].right } });
    gas.advance(30 * 60000 + 60000);                 // 1 minute after the end: still taken
    const s = gas.post({ a: 'sync', id, d: dev(41), tok: b.tok, seq: 2, ans: { 1: SHEET[b.ver][1].right, 2: SHEET[b.ver][2].right } });
    assert.equal(s.status, 'running');
    assert.ok(s.remaining < 0);
    gas.advance(60000);                              // 2 minutes after: refused, and submitted with what was saved
    const s2 = gas.post({ a: 'sync', id, d: dev(41), tok: b.tok, seq: 3, ans: answersFor(SHEET[b.ver], 'right') });
    assert.equal(s2.state, 'submitted');
    assert.equal(s2.score, 2);
    assert.match(row(id).Events, /time up, submitted by the server/);
    // Others still running and long past the time: the teacher page submits them.
    const l = T('list');
    assert.ok(l.attempts.filter((x) => x.status === 'in progress').length === 0, 'every running attempt was submitted');
  });

  await t.test('teacher passphrase lock-out', () => {
    for (let i = 0; i < 10; i++) gas.post({ a: 'teacher', pass: 'guess' + i, do: 'list' });
    assert.equal(T('list').error, 'locked');
  });

  await t.test('the Sheet keeps text as text', () => {
    const sh = gas.sheet('Attempts');
    const rec = sh.records().find((r) => String(r['Student no.']) === '410000011');
    assert.equal(typeof rec['Student no.'], 'string');
    assert.equal(typeof rec.Answers, 'string');
    assert.deepEqual(sh.hidden, [[17, 5], [27, 1]]);
  });
});
