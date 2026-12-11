/* End-to-end test of the final exam in a real browser (Chromium through Playwright), against final-exam.gs
 * running on the stand-in services (gas-mock.mjs).
 *   node final/tools/test/e2e.mjs [--shots <folder>]
 * Needs Playwright with Chromium (require('playwright') must work).
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { FINAL, ROOT, KEY_DEMO, KEY_TYPES, tempDir, build, typesSource, makeGas, answerSheet, score } from './util.mjs';
import { startServers } from './servers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const argv = process.argv.slice(2);
const SHOTS = argv.includes('--shots') ? argv[argv.indexOf('--shots') + 1] : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const tmp = tempDir('final-e2e');
const exams = join(tmp, 'exams');
const DEMO_SRC = join(FINAL, 'tools', 'demo', 'exam.json');
build(DEMO_SRC, exams, KEY_DEMO);
const TYPES_SRC = typesSource(tmp);
build(TYPES_SRC, exams, KEY_TYPES);
const SHEET = answerSheet(DEMO_SRC), TSHEET = answerSheet(TYPES_SRC);

const PASS = 'a long teacher phrase';
const gas = makeGas(exams);
gas.setup();
gas.setSetting('Exam key', KEY_DEMO);
gas.setSetting('Teacher passphrase', PASS);
gas.setRoster([['84202', '410000001', 'Amy Chen'], ['84202', '410000002', 'Ben Lin'], ['89154', '410000003', 'Cara Wu']]);

const srv = await startServers({ root: ROOT, examsDir: exams, gas, syncMs: 2500 });
const browser = await chromium.launch();
const errors = [];
let n = 0;
async function step(name, fn) {
  const t0 = Date.now();
  await fn();
  console.log(`ok ${++n} - ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}
async function shot(page, name) { if (SHOTS) await page.screenshot({ path: join(SHOTS, name + '.png') }); }
async function newPage(label) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  // While the test breaks POST on purpose, the browser reports the refused answers: expected.
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text()) && !(srv.opts.postBroken && /CORS|ERR_FAILED/.test(m.text()))) errors.push(`${label} console: ${m.text()}`); });
  page.on('dialog', (d) => d.accept());
  return page;
}
const row = (id) => gas.sheet('Attempts').records().filter((r) => String(r['Student no.']) === id && String(r.Exam).indexOf('(reset') < 0).pop();
const h2 = (page) => page.locator('#card h2');

// The steps before the exam.
async function enter(page, id, pin, { cls = '', name = '', wrongPin = false } = {}) {
  await page.goto(`${srv.siteUrl}/final/${cls ? '?c=' + cls : ''}`);
  await page.fill('#g-id', id);
  await page.click('#f button[type=submit]');
  if (name) {
    await page.waitForSelector('#g-name', { state: 'visible' });
    await page.fill('#g-name', name);
    await page.click('#f button[type=submit]');
  }
  await page.click('#hs-play');
  await page.waitForSelector('#hs-ok:not([disabled])', { timeout: 10000 });
  await page.click('#hs-ok');
  await page.waitForSelector('#g-pin');
  if (wrongPin) {
    await page.fill('#g-pin', String((Number(pin) + 1) % 1000000).padStart(6, '0'));
    await page.click('#f button[type=submit]');
    await page.waitForSelector('#card .err:not([hidden])');
    assert.match(await page.textContent('#card .err'), /not right/);
  }
  await page.fill('#g-pin', pin);
  await page.click('#f button[type=submit]');
}

// Answer questions on the page: keys -> 'right' or 'wrong'. Returns what was given.
async function answer(page, sheet, which) {
  const given = {};
  for (const [k, kind] of Object.entries(which)) {
    const q = sheet[k], v = q[kind];
    const box = page.locator(`.q[data-k="${k}"]`);
    if (q.t === 'gap') await box.locator('input').fill(v);
    else if (q.t === 'sel' || q.t === 'box') await box.locator('select').selectOption(v);
    else for (const x of [].concat(v)) await box.locator(`.opt[data-k="${x}"]`).click();
    given[k] = v;
  }
  return given;
}
async function tabCounts(page) { return page.$$eval('.xtab .cnt', (els) => els.map((e) => e.textContent)); }
async function waitSaved(page) { await page.waitForFunction(() => document.querySelector('#xsave').textContent === 'All answers saved', null, { timeout: 15000 }); }
async function veil(page, re, timeout = 15000) {
  await page.waitForFunction((src) => { const v = document.querySelector('.veil h2'); return v && new RegExp(src).test(v.textContent); }, re.source, { timeout });
}
async function teacherRow(tp, id, re, timeout = 15000) {
  await tp.waitForFunction(([i, src]) => { const r = document.querySelector(`tr[data-key="r|${i}"]`); return r && new RegExp(src).test(r.textContent); }, [id, re.source], { timeout });
}
const teacherBtn = (tp, id, a) => tp.locator(`tr[data-key="r|${id}"] button[data-a="${a}"]`);

let PIN = '', tp;
try {
  await step('teacher page: passphrase, new PIN', async () => {
    tp = await newPage('teacher');
    await tp.goto(`${srv.siteUrl}/final/teacher.html`);
    await tp.fill('#pass', 'wrong');
    await tp.click('#lf button');
    await tp.waitForSelector('#lerr:not([hidden])');
    await tp.fill('#pass', PASS);
    await tp.click('#lf button');
    await tp.waitForSelector('#main:not([hidden])');
    assert.match(await tp.textContent('#pin'), /Closed/);
    assert.match(await tp.textContent('#facts'), /Exam key OK/);
    await tp.click('#newpin');
    await tp.waitForFunction(() => /^\d{6}$/.test(document.querySelector('#pin').textContent));
    PIN = await tp.textContent('#pin');
    await shot(tp, '01-teacher-empty');
  });

  const amy1 = await newPage('amy-pc1');
  let ver1 = '', given1 = {};
  await step('student: number, headset, wrong PIN then right PIN, details, start', async () => {
    await amy1.goto(`${srv.siteUrl}/final/?c=84202`);
    await shot(amy1, '02-student-number');
    await amy1.fill('#g-id', '41000009');
    await amy1.click('#f button[type=submit]');
    await amy1.waitForSelector('#card .err:not([hidden])');
    assert.match(await amy1.textContent('#card .err'), /not on the list/);
    await enter(amy1, ' 410000001 ', PIN, { cls: '84202', wrongPin: true });
    await amy1.waitForSelector('#c-go');
    assert.match(await amy1.textContent('#card'), /Amy Chen/);
    assert.match(await amy1.textContent('#card'), /30 minutes, in 2 sections \(Reading, Listening\)/);
    await shot(amy1, '03-student-confirm');
    await amy1.click('#c-go');
    await amy1.waitForSelector('#exam:not([hidden])');
    assert.deepEqual(await tabCounts(amy1), ['0/10', '0/10']);
    ver1 = row('410000001').Version;
    assert.match(ver1, /^[ABCD]$/);
    assert.ok((await amy1.textContent('.xsec[data-i="0"] article.text')).length > 500, 'the reading text is there');
  });

  await step('answer the reading, go to the listening; the recording loads', async () => {
    const which = {};
    for (let i = 1; i <= 10; i++) which[i] = i === 1 ? 'wrong' : 'right';
    Object.assign(given1, await answer(amy1, SHEET[ver1], which));
    assert.deepEqual(await tabCounts(amy1), ['10/10', '0/10']);
    await shot(amy1, '04-reading');
    await amy1.click('.xsec[data-i="0"] .secnav .btn:not(.alt)');
    await amy1.waitForSelector('.xsec[data-i="1"]:not([hidden])');
    await amy1.waitForSelector('.xsec[data-i="1"] audio:not([hidden])', { timeout: 20000 });
    const media = await amy1.$eval('.xsec[data-i="1"] audio', (a) => new Promise((res) => {
      const done = () => res({ src: a.src.slice(0, 5), dur: a.duration, err: a.error && a.error.code });
      if (a.readyState >= 1) done(); else { a.addEventListener('loadedmetadata', done); a.addEventListener('error', done); setTimeout(done, 8000); }
    }));
    assert.equal(media.src, 'blob:');
    assert.ok(media.dur > 30, 'the decrypted recording plays: ' + JSON.stringify(media));
    Object.assign(given1, await answer(amy1, SHEET[ver1], { 11: 'right', 12: 'right', 13: 'right', 14: 'right', 15: 'right' }));
    await waitSaved(amy1);
    assert.equal(row('410000001').Answered, 15);
    await shot(amy1, '05-listening');
  });

  await step('teacher pauses: the clock stops and the page says the answers are saved', async () => {
    await teacherRow(tp, '410000001', /In progress/);
    await teacherBtn(tp, '410000001', 'pause').click();
    await teacherRow(tp, '410000001', /Paused/);
    await veil(amy1, /paused your exam/);
    await amy1.waitForFunction(() => /answers are saved/.test(document.querySelector('.veil .vstat').textContent), null, { timeout: 10000 });
    const c1 = await amy1.textContent('#xclock');
    await amy1.waitForTimeout(1500);
    assert.equal(await amy1.textContent('#xclock'), c1);
    await teacherRow(tp, '410000001', /answers saved/, 20000);
    await shot(amy1, '06-paused');
    await shot(tp, '07-teacher-paused');
  });

  const amy2 = await newPage('amy-pc2');
  await step('another computer: the exam moves there with the answers, still paused', async () => {
    await enter(amy2, '410000001', PIN, { cls: '84202' });
    await amy2.waitForFunction(() => /Welcome back/.test(document.querySelector('#card h2').textContent));
    assert.match(await amy2.textContent('#card'), /moved to this computer/);
    assert.match(await amy2.textContent('#card'), /paused/);
    await amy2.click('#card .btn');
    await amy2.waitForSelector('#exam:not([hidden])');
    await veil(amy2, /paused your exam/);
    assert.deepEqual(await tabCounts(amy2), ['10/10', '5/10']);
    for (const [k, v] of Object.entries(given1)) {
      const q = SHEET[ver1][k], box = amy2.locator(`.q[data-k="${k}"]`);
      if (q.t === 'gap') assert.equal(await box.locator('input').inputValue(), v);
      else if (q.t === 'sel' || q.t === 'box') assert.equal(await box.locator('select').inputValue(), v);
      else assert.deepEqual(await box.locator('.opt.sel').evaluateAll((b) => b.map((x) => x.dataset.k)), [].concat(v));
    }
    await amy1.waitForFunction(() => /exam has moved/.test(document.querySelector('#card h2').textContent), null, { timeout: 15000 });
    await teacherRow(tp, '410000001', /Paused/);
    assert.equal(row('410000001').Computers, 2);
  });

  await step('teacher resumes; the student finishes and submits on the new computer; the score is shown', async () => {
    await teacherBtn(tp, '410000001', 'resume').click();
    await veil(amy2, /restarted/);
    await amy2.click('.veil .btn');
    await amy2.click('.xtab[data-i="1"]');
    Object.assign(given1, await answer(amy2, SHEET[ver1], { 16: 'right', 17: 'right', 18: 'right', 19: 'right', 20: 'wrong' }));
    const c1 = await amy2.textContent('#xclock');
    await amy2.waitForTimeout(1300);
    assert.notEqual(await amy2.textContent('#xclock'), c1, 'the clock runs again');
    await amy2.click('.xsec[data-i="1"] .secnav .btn:not(.alt)');
    await veil(amy2, /Submit your exam/);
    assert.match(await amy2.textContent('.veil'), /Reading: 10 of 10 answered.*Listening: 10 of 10 answered/);
    await amy2.click('#v-yes');
    await amy2.waitForSelector('#card.done', { timeout: 15000 });
    const expect = score(SHEET[ver1], given1);
    assert.equal(expect, 18);
    assert.match(await amy2.textContent('#card .score'), new RegExp(`Your score: ${expect} / 20`));
    assert.match(await amy2.textContent('#card .secs'), /Reading 9 \/ 10.*Listening 9 \/ 10/);
    await shot(amy2, '08-done');
    const r = row('410000001');
    assert.equal(r.Status, 'submitted');
    assert.equal(r.Score, 18);
    assert.match(r.Events, /started.*paused by the teacher.*moved to computer 2.*resumed by the teacher.*submitted \(by the student\)/);
    await teacherRow(tp, '410000001', /Submitted.*18 \/ 20/);
  });

  const ben = await newPage('ben');
  await step('reload during the exam: back without the PIN, unsaved answers kept, recorded as leaving', async () => {
    await enter(ben, '410000002', PIN, { cls: '84202' });
    await ben.click('#c-go');
    await ben.waitForSelector('#exam:not([hidden])');
    const v = row('410000002').Version;
    await answer(ben, SHEET[v], { 2: 'right' });
    await ben.reload();
    await ben.waitForFunction(() => document.querySelector('#card h2').textContent === 'Your exam');
    assert.match(await ben.textContent('#card'), /reloaded/);
    await ben.click('#card .btn');
    await ben.waitForSelector('#exam:not([hidden])');
    assert.deepEqual(await tabCounts(ben), ['1/10', '0/10']);
    await waitSaved(ben);
    assert.equal(row('410000002').Departures, 1);
  });

  await step('leaving the page twice more submits the exam automatically', async () => {
    const away = async () => {
      await ben.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
      await ben.waitForTimeout(200);
      await ben.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    };
    await away();
    await veil(ben, /left the exam page/);
    assert.match(await ben.textContent('.veil'), /\(2 of 3\).*once more/);
    await shot(ben, '09-left-page');
    await ben.click('.veil .btn');
    await away();
    await ben.waitForSelector('#card.done', { timeout: 15000 });
    const r = row('410000002');
    assert.equal(r.Status, 'submitted');
    assert.equal(r.Departures, 3);
    assert.match(r.Events, /submitted \(left the page 3 times\)/);
    assert.match(r['Departure log'], /reloaded the page.*switched tab or app.*switched tab or app/);
  });

  const cara = await newPage('cara');
  await step('time up: the page submits by itself when the clock reaches zero', async () => {
    await enter(cara, '410000003', PIN, { cls: '89154' });
    await cara.click('#c-go');
    await cara.waitForSelector('#exam:not([hidden])');
    const v = row('410000003').Version;
    await answer(cara, SHEET[v], { 1: 'right', 2: 'right' });
    await waitSaved(cara);
    gas.advance(30 * 60000 - 12000);           // the server's clock jumps to 12 seconds before the end
    await cara.waitForFunction(() => /^0:/.test(document.querySelector('#xclock').textContent), null, { timeout: 10000 });
    await cara.waitForSelector('#card.done', { timeout: 30000 });
    assert.match(await cara.textContent('#card .score'), /2 \/ 20/);
    assert.match(row('410000003').Events, /submitted \(time up\)/);
  });

  await step('no roster, typed name, every question type, and the GET fallback when POST answers cannot be read', async () => {
    gas.setSetting('Exam', 'typetest');
    gas.setSetting('Exam key', KEY_TYPES);
    gas.setRoster([]);
    srv.opts.postBroken = true;
    const gets = srv.opts.log.length;
    const tess = await newPage('tess');
    await enter(tess, 't100', PIN, { name: 'Tess Type' });
    await tess.waitForSelector('#c-go');
    assert.match(await tess.textContent('#card'), /Tess Type/);
    await tess.click('#c-go');
    await tess.waitForSelector('#exam:not([hidden])');
    const v = row('T100').Version;
    // Choose TWO: a third letter is not taken.
    await tess.click('.q[data-k="6-7"] .opt[data-k="A"]');
    await tess.click('.q[data-k="6-7"] .opt[data-k="C"]');
    await tess.click('.q[data-k="6-7"] .opt[data-k="E"]');
    assert.deepEqual(await tess.locator('.q[data-k="6-7"] .opt.sel').evaluateAll((b) => b.map((x) => x.dataset.k)), ['A', 'C']);
    assert.deepEqual(await tabCounts(tess), ['2/10', '0/3'], 'questions 6-7 count as two');
    await tess.click('.q[data-k="6-7"] .opt[data-k="A"]');
    await tess.click('.q[data-k="6-7"] .opt[data-k="C"]');
    await shot(tess, '10-types-reading');
    const which = Object.fromEntries(Object.keys(TSHEET[v]).map((k) => [k, 'right']));
    const r1 = {}, r2 = {};
    Object.keys(which).forEach((k) => { (TSHEET[v][k].s === 0 ? r1 : r2)[k] = 'right'; });
    await answer(tess, TSHEET[v], r1);
    await tess.click('.xtab[data-i="1"]');
    await answer(tess, TSHEET[v], r2);
    assert.deepEqual(await tabCounts(tess), ['10/10', '3/3']);
    await shot(tess, '11-types-listening');
    await tess.click('#xsubmit');
    await tess.click('#v-yes');
    await tess.waitForSelector('#card.done', { timeout: 15000 });
    assert.match(await tess.textContent('#card .score'), /15 \/ 15/);
    const used = srv.opts.log.slice(gets);
    assert.ok(used.some((x) => x.m === 'GET' && x.a === 'submit'), 'the answers went by GET');
    srv.opts.postBroken = false;
  });

  await step('teacher: reopen, reset, PIN shown large', async () => {
    await tp.click('#refresh');
    await teacherRow(tp, 'T100', /Submitted/);
    await teacherBtn(tp, 'T100', 'reopen').click();
    await teacherRow(tp, 'T100', /Paused/);
    await teacherBtn(tp, 'T100', 'reset').click();
    await tp.waitForFunction(() => !document.querySelector('tr[data-key="r|T100"]'));
    await tp.click('#showpin');
    assert.equal(await tp.textContent('.big .p'), PIN);
    await shot(tp, '12-pin-large');
    await tp.click('.big');
    await tp.click('#closepin');
    await tp.waitForFunction(() => /Closed/.test(document.querySelector('#pin').textContent));
  });

  assert.deepEqual(errors, [], 'no errors in the pages');
  console.log(`\nAll ${n} steps passed.`);
} catch (e) {
  console.error('FAILED at step ' + (n + 1) + ':', e);
  if (errors.length) console.error('Page errors:', errors);
  console.error('Server requests (last 15):', srv.opts.log.slice(-15));
  process.exitCode = 1;
} finally {
  await browser.close();
  await srv.close();
}
