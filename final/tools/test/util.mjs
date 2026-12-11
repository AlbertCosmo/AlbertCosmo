/* Shared by the tests: building exams into a temporary folder, the stand-in server, and the right answers. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGas } from './gas-mock.mjs';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const FINAL = resolve(HERE, '..', '..');
export const ROOT = resolve(FINAL, '..');
export const SITE = 'https://albertcosmo.github.io/final/exams/';

// Fixed test keys: the files built with them only live in a temporary folder.
export const KEY_DEMO = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
export const KEY_TYPES = 'ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100';

export function tempDir(name) { return mkdtempSync(join(tmpdir(), name + '-')); }

export function build(src, outDir, key) {
  return execFileSync(process.execPath, [join(FINAL, 'tools', 'build.mjs'), src, '--key', key, '--out', outDir], { encoding: 'utf8' });
}

// A second, small exam with every question type, written to a temporary folder.
export function typesSource(dir) {
  const audio = join(ROOT, 'assets', 'audio', 'dead-giveaway.mp3');
  const A = {
    sections: [
      { title: 'Reading', parts: [{ label: 'Part 1', title: 'A short text', text: '<p>The old café was busy. The ice age ended long ago.</p>', groups: [
        { h: 'Questions 1–3', guide: 'YNG', qs: [
          { n: 1, t: 'yng', q: 'The writer likes the café.', a: 'YES' },
          { n: 2, t: 'yng', q: 'The café is cheap.', a: 'NOT GIVEN' },
          { n: 3, t: 'tf', q: 'The café was empty.', a: 'FALSE' }] },
        { h: 'Questions 4–5', ins: 'Choose the heading.', list: [['i', 'Heading one'], ['ii', 'Heading two'], ['iii', 'Heading three']], qs: [
          { n: 4, t: 'sel', q: 'Paragraph A', a: 'ii' },
          { n: 5, t: 'sel', q: 'Paragraph B', a: 'iii' }] },
        { h: 'Questions 6–7', qs: [
          { n: '6–7', t: 'multi', pick: 2, q: 'Which TWO are true?', o: ['one', 'two', 'three', 'four', 'five'], a: ['B', 'D'] }] },
        { h: 'Question 8', qs: [
          { n: 8, t: 'multi', q: 'Choose all the true ones.', o: ['one', 'two', 'three', 'four'], a: ['A', 'C'], marks: 2 }] },
        { h: 'Questions 9–10', qs: [
          { n: 9, t: 'gap', pre: 'The old', post: 'was busy.', acc: ['café', 'cafe'], lim: 2 },
          { n: 10, t: 'gap', q: 'What ended long ago?', acc: ['the ice age'], lim: 3 }] }] }] },
      { title: 'Listening', kind: 'listening', parts: [{ label: 'Part 1', audio: { src: audio, label: 'Recording 1' }, groups: [
        { h: 'Questions 11–12', words: ['apple', 'banana', 'cherry'], qs: [
          { n: 11, t: 'box', pre: 'I like', post: '.', a: 'banana' },
          { n: 12, t: 'box', q: 'Best fruit:', a: 'cherry' }] },
        { h: 'Question 13', qs: [{ n: 13, t: 'mcq', q: 'Pick one.', o: ['x', 'y', 'z'], a: 'C', marks: 2 }] }] }] }]
  };
  const B = JSON.parse(JSON.stringify(A));
  B.sections[0].parts[0].groups[0].qs[0].a = 'NO';
  const src = { exam: 'typetest', title: 'Every question type', minutes: 20, versions: { A, B } };
  const file = join(dir, 'typetest.json');
  writeFileSync(file, JSON.stringify(src, null, 1));
  return file;
}

// The website as the server sees it: key.json files from the temporary build.
export function makeGas(examsDir) {
  return loadGas(join(FINAL, 'final-exam.gs'), {
    fetch(url) {
      if (!url.startsWith(SITE)) return { code: 404, text: 'not found' };
      const rel = decodeURIComponent(url.slice(SITE.length).split('?')[0]);
      const f = join(examsDir, rel);
      return existsSync(f) ? { code: 200, text: readFileSync(f, 'utf8') } : { code: 404, text: 'not found' };
    }
  });
}

const keyOf = (n) => String(n).trim().replace(/[–—]/g, '-').replace(/\s+/g, '');

// For each version: question key -> { t, right (an answer that gets full marks), wrong (one that gets none), m, s }.
export function answerSheet(srcFile) {
  const src = JSON.parse(readFileSync(srcFile, 'utf8'));
  const out = {};
  for (const [v, ver] of Object.entries(src.versions)) {
    const o = {};
    ver.sections.forEach((sec, si) => sec.parts.forEach((p) => p.groups.forEach((g) => g.qs.forEach((q) => {
      const k = keyOf(q.n);
      let right, wrong, m = 1;
      if (q.t === 'mcq') { right = q.a; wrong = q.a === 'A' ? 'B' : 'A'; m = q.marks || 1; }
      else if (q.t === 'tf') { right = q.a; wrong = q.a === 'TRUE' ? 'FALSE' : 'TRUE'; }
      else if (q.t === 'tfng') { right = q.a; wrong = q.a === 'TRUE' ? 'FALSE' : 'TRUE'; }
      else if (q.t === 'yng') { right = q.a; wrong = q.a === 'YES' ? 'NO' : 'YES'; }
      else if (q.t === 'multi') {
        const letters = 'ABCDEFGHIJ'.slice(0, q.o.length).split('');
        if (q.pick) { right = [...q.a].slice(0, q.pick).sort(); wrong = letters.filter((x) => !q.a.includes(x)).slice(0, q.pick); m = q.pick; }
        else { right = [...q.a].sort(); wrong = letters.filter((x) => !q.a.includes(x)).slice(0, 1); m = q.marks || 1; }
      } else if (q.t === 'sel') { const list = q.list || g.list; right = String(q.a); wrong = list.map((x) => String(x[0])).find((x) => x !== right); }
      else if (q.t === 'box') { const w = q.words || g.words; right = String(q.a); wrong = w.find((x) => x !== right); }
      else if (q.t === 'gap') { right = [].concat(q.acc || q.a)[0]; wrong = 'zzz'; }
      if (q.t !== 'multi' && q.t !== 'mcq' && q.marks) m = q.marks;
      o[k] = { t: q.t, right, wrong, m, s: si, pick: q.pick, lim: q.lim };
    }))));
    out[v] = o;
  }
  return out;
}

export function score(sheet, answers) {
  let s = 0;
  for (const [k, q] of Object.entries(sheet)) if (JSON.stringify(answers[k]) === JSON.stringify(q.right)) s += q.m;
  return s;
}
