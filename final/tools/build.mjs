#!/usr/bin/env node
/* Builds a final exam for final/index.html from a source file (JSON with the passages, questions and answers).
 *
 *   node final/tools/build.mjs <source.json> [--exam <name>] [--key <64 hex>] [--out <folder>]
 *       Writes final/exams/<name>/ and prints the Exam key. Without --key a new key is made: the teacher then
 *       puts it in the Settings tab of the exam Sheet. Rebuilding with the same key and the same content gives
 *       the same files, byte for byte.
 *
 *   node final/tools/build.mjs --unpack final/exams/<name> --key <64 hex> [--to <folder>]
 *       Recovers the source (exam.json, with the answers) and the audio from the encrypted build.
 *
 * What is written, all of it safe to publish:
 *   <V>.bin        each version's paper (passages, questions, options; no answers), AES-256-GCM
 *   audio/*.bin    the recordings, AES-256-GCM (each paper carries the keys of its own recordings)
 *   key.json       for the server: per question its section, type, marks and HMAC-SHA256 hashes of the
 *                  accepted answers (useless without the Exam key)
 *   source.bin     the whole source with answers and explanations, encrypted, so it can be recovered
 * The server (final-exam.gs) derives the same keys from the Exam key; see the key functions below.
 *
 * The source format is described in final/README.md; final/tools/demo/exam.json is a complete example.
 */
import { createHmac, createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = resolve(HERE, '..', 'exams');

// ---------------------------------------------------------------- keys (must match final-exam.gs)
const hmac = (key, msg) => createHmac('sha256', Buffer.from(key, 'utf8')).update(msg, 'utf8').digest();
const hmacHex = (key, msg) => hmac(key, msg).toString('hex');
const paperKey = (master, exam, v) => hmac(master, `paper|${exam}|${v}`);
const audioKey = (master, exam, id) => hmac(master, `audio|${exam}|${id}`);
const sourceKey = (master, exam) => hmac(master, `source|${exam}`);
const answerKey = (master, exam) => hmacHex(master, `answers|${exam}`);
const checkValue = (master, exam) => hmacHex(master, `check|${exam}`).slice(0, 16);
const answerHash = (ak, exam, v, n, val) => hmacHex(ak, `${exam}|${v}|${n}|${val}`).slice(0, 16);

// Typed answers are compared after this (final-exam.gs has the same function).
function normText(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/[\u2010-\u2015]/g, '-')
    .replace(/[^a-z0-9' -]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '').trim().replace(/^(the|a|an) /, '');
}

// AES-256-GCM with a synthetic IV (an HMAC of the content), so the same content gives the same file.
// File layout: 12-byte IV, then the ciphertext, then the 16-byte tag (what WebCrypto expects).
function seal(key, plain) {
  const iv = createHmac('sha256', key).update(plain).digest().subarray(0, 12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
}
function open(key, buf) {
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]);
}

// ---------------------------------------------------------------- arguments
function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      o[k] = v;
    } else o._.push(a);
  }
  return o;
}
function die(msg) { console.error('Error: ' + msg); process.exit(1); }

// ---------------------------------------------------------------- checking and converting the source
const CHOICES = { tf: ['TRUE', 'FALSE'], tfng: ['TRUE', 'FALSE', 'NOT GIVEN'], yng: ['YES', 'NO', 'NOT GIVEN'] };
const TYPES = ['mcq', 'tf', 'tfng', 'yng', 'multi', 'sel', 'box', 'gap'];
const KINDS = ['reading', 'listening'];
const LETTERS = 'ABCDEFGHIJ';

function keyOf(n) { return String(n).trim().replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ''); }

function convertQuestion(q, g, where, ctx) {
  const at = `${where}, question ${q && q.n}`;
  if (!q || q.n === undefined || q.n === null || q.n === '') throw new Error(`${where}: a question has no "n" (its number)`);
  const k = keyOf(q.n);
  if (!/^\d{1,3}(-\d{1,3})?$/.test(k)) throw new Error(`${at}: "n" must be a number such as 7, or a range such as "39-40"`);
  if (ctx.keys.has(k)) throw new Error(`${at}: the number ${q.n} is used twice in this version`);
  ctx.keys.add(k);
  if (!TYPES.includes(q.t)) throw new Error(`${at}: unknown type "${q.t}" (use one of ${TYPES.join(', ')})`);

  const out = { k, n: String(q.n), t: q.t };       // what the student's paper gets
  const key = { n: k, s: ctx.section, t: q.t, m: 1, h: [] };   // what the server gets
  const hash = (val) => answerHash(ctx.ak, ctx.exam, ctx.v, k, val);
  const text = (f) => { if (q[f] !== undefined) out[f] = ctx.inline(String(q[f])); };
  ['q', 'pre', 'post'].forEach(text);

  if (q.t === 'mcq' || q.t === 'multi') {
    if (!Array.isArray(q.o) || q.o.length < 2 || q.o.length > LETTERS.length) throw new Error(`${at}: "o" must list 2 to ${LETTERS.length} options`);
    out.o = q.o.map((o) => ctx.inline(String(o)));
  }
  const letters = q.o ? LETTERS.slice(0, q.o.length).split('') : [];

  if (q.t === 'mcq') {
    if (!letters.includes(q.a)) throw new Error(`${at}: "a" must be one of ${letters.join(', ')}`);
    key.h = [hash(q.a)];
  } else if (CHOICES[q.t]) {
    if (!CHOICES[q.t].includes(q.a)) throw new Error(`${at}: "a" must be one of ${CHOICES[q.t].join(', ')}`);
    key.h = [hash(q.a)];
  } else if (q.t === 'multi') {
    const a = [...new Set([].concat(q.a || []))];
    if (!a.length || a.some((x) => !letters.includes(x))) throw new Error(`${at}: "a" must list the correct letters, from ${letters.join(', ')}`);
    if (q.pick !== undefined) {
      const p = Number(q.pick);
      if (!(p >= 1 && p <= letters.length && Number.isInteger(p))) throw new Error(`${at}: "pick" must be a whole number of letters`);
      if (a.length < p) throw new Error(`${at}: "pick" is ${p} but "a" has only ${a.length} letters`);
      out.pick = p; key.pick = p; key.m = p;           // one mark for each correct letter
      key.h = a.map(hash);
    } else {
      key.m = Number(q.marks) || 1;                     // choose all that are correct: all or nothing
      key.h = [hash([...a].sort().join(','))];
    }
  } else if (q.t === 'sel') {
    const list = q.list || g.list;
    if (!Array.isArray(list) || !list.length) throw new Error(`${at}: "sel" needs a "list" of [key, text] in the question or its group`);
    const keys = list.map((x) => String(x[0]));
    if (!keys.includes(String(q.a))) throw new Error(`${at}: "a" must be one of ${keys.join(', ')}`);
    if (q.list) out.list = q.list.map((x) => [String(x[0]), ctx.inline(String(x[1]))]);
    key.h = [hash(String(q.a).trim())];                 // the server trims what the student sends
  } else if (q.t === 'box') {
    const w = q.words || g.words;
    if (!Array.isArray(w) || !w.length) throw new Error(`${at}: "box" needs "words" in the question or its group`);
    if (!w.map(String).includes(String(q.a))) throw new Error(`${at}: "a" must be one of the words in the box`);
    if (q.words) out.words = q.words.map(String);
    key.h = [hash(String(q.a).trim())];
  } else if (q.t === 'gap') {
    const acc = [].concat(q.acc !== undefined ? q.acc : q.a !== undefined ? q.a : []).map(String);
    const normed = [...new Set(acc.map(normText).filter(Boolean))];
    if (!normed.length) throw new Error(`${at}: "gap" needs "acc", the accepted answers`);
    if (q.lim !== undefined) {
      const l = Number(q.lim);
      if (!(l >= 1 && Number.isInteger(l))) throw new Error(`${at}: "lim" must be a whole number of words`);
      out.lim = l; key.lim = l;
      acc.forEach((x) => { if (x.trim().split(/\s+/).length > l) throw new Error(`${at}: the accepted answer "${x}" is longer than ${l} word(s)`); });
    }
    key.h = normed.map(hash);
  }
  if (q.t !== 'multi' && q.marks !== undefined) key.m = Number(q.marks) || 1;
  if (key.m !== 1) out.m = key.m;
  return { out, key };
}

const GROUP_FIELDS = ['h', 'ins', 'guide'];
function convertVersion(v, src, ctx) {
  const ver = src.versions[v];
  if (!ver || !Array.isArray(ver.sections) || !ver.sections.length) throw new Error(`version ${v}: "sections" is missing`);
  ctx.v = v; ctx.keys = new Set();
  const paper = { exam: ctx.exam, version: v, title: src.title || '', minutes: src.minutes || null, sections: [] };
  const key = { sections: [], qs: [] };
  ver.sections.forEach((s, si) => {
    const where = `version ${v}, section ${si + 1}`;
    if (!s.title) throw new Error(`${where}: "title" is missing`);
    const kind = s.kind || (/listen/i.test(s.title) ? 'listening' : 'reading');
    if (!KINDS.includes(kind)) throw new Error(`${where}: "kind" must be reading or listening`);
    if (!Array.isArray(s.parts) || !s.parts.length) throw new Error(`${where}: "parts" is missing`);
    ctx.section = si;
    const sec = { title: String(s.title), kind, parts: [] };
    if (s.intro) sec.intro = ctx.inline(String(s.intro));
    let outOf = 0;
    s.parts.forEach((p, pi) => {
      const pw = `${where}, part ${pi + 1}`;
      const part = {};
      ['label', 'title'].forEach((f) => { if (p[f]) part[f] = String(p[f]); });
      if (p.text) part.text = ctx.inline(String(p.text));
      if (p.audio) part.audio = ctx.audio(p.audio, pw);
      if (kind === 'listening' && !part.audio) throw new Error(`${pw}: a listening part needs "audio"`);
      if (!Array.isArray(p.groups) || !p.groups.length) throw new Error(`${pw}: "groups" is missing`);
      part.groups = p.groups.map((g, gi) => {
        const gw = `${pw}, group ${gi + 1}`;
        const grp = {};
        GROUP_FIELDS.forEach((f) => { if (g[f]) grp[f] = ctx.inline(String(g[f])); });
        if (g.list) grp.list = g.list.map((x) => [String(x[0]), ctx.inline(String(x[1]))]);
        if (g.words) grp.words = g.words.map(String);
        if (!Array.isArray(g.qs) || !g.qs.length) throw new Error(`${gw}: "qs" is missing`);
        grp.qs = g.qs.map((q) => {
          const r = convertQuestion(q, g, gw, ctx);
          key.qs.push(r.key); outOf += r.key.m;
          return r.out;
        });
        return grp;
      });
      sec.parts.push(part);
    });
    paper.sections.push(sec);
    key.sections.push({ title: sec.title, outOf });
  });
  return { paper, key };
}

// ---------------------------------------------------------------- build
function build(o) {
  const srcPath = resolve(o._[0]);
  if (!existsSync(srcPath)) die(`no such file: ${srcPath}`);
  let src;
  try { src = JSON.parse(readFileSync(srcPath, 'utf8')); } catch (e) { die(`${srcPath} is not valid JSON: ${e.message}`); }
  const exam = String(o.exam || src.exam || '').toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(exam)) die('the exam name (--exam or "exam" in the source) must be lower-case letters, digits and hyphens');
  if (!src.versions || !Object.keys(src.versions).length) die('the source has no "versions"');
  const versions = Object.keys(src.versions).sort();
  versions.forEach((v) => { if (!/^[A-Z0-9]{1,3}$/.test(v)) die(`version names must be capital letters or digits, such as A: got "${v}"`); });

  let master = o.key && o.key !== true ? String(o.key).toLowerCase() : '';
  const newKey = !master;
  if (newKey) master = randomBytes(32).toString('hex');
  if (!/^[0-9a-f]{64}$/.test(master)) die('--key must be 64 hex digits');

  const outDir = join(resolve(o.out || DEFAULT_OUT), exam);
  const srcDir = dirname(srcPath);
  const ak = answerKey(master, exam);

  // Audio: one encrypted file per recording, named by a hash of its content.
  const audioOut = new Map();           // id -> { file, bytes, from }
  const audio = (a, where) => {
    const spec = typeof a === 'string' ? { src: a } : a;
    if (!spec || !spec.src) throw new Error(`${where}: "audio" needs a file`);
    const file = resolve(srcDir, spec.src);
    if (!existsSync(file)) throw new Error(`${where}: audio file not found: ${spec.src}`);
    const bytes = readFileSync(file);
    const id = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    if (!audioOut.has(id)) audioOut.set(id, { bytes, from: spec.src, sealed: seal(audioKey(master, exam, id), bytes) });
    const ext = extname(file).toLowerCase();
    const type = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.webm': 'audio/webm' }[ext];
    if (!type) throw new Error(`${where}: unsupported audio type ${ext}`);
    const r = { src: `audio/${id}.bin`, key: audioKey(master, exam, id).toString('hex'), type };
    if (spec.label) r.label = String(spec.label);
    return r;
  };
  // Pictures in the text (<img src="file.png">) are put into the paper itself, so they are encrypted with it.
  const inline = (html) => html.replace(/(<img\b[^>]*?\bsrc=)(["'])([^"']+)\2/gi, (m, pre, q, s) => {
    if (/^(data:|https?:)/i.test(s)) return m;
    const file = resolve(srcDir, s);
    if (!existsSync(file)) throw new Error(`picture not found: ${s}`);
    const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp' }[extname(file).toLowerCase()];
    if (!type) throw new Error(`unsupported picture type: ${s}`);
    return `${pre}${q}data:${type};base64,${readFileSync(file).toString('base64')}${q}`;
  });

  const ctx = { exam, ak, audio, inline };
  const papers = {}, keys = {};
  try {
    versions.forEach((v) => { const r = convertVersion(v, src, ctx); papers[v] = r.paper; keys[v] = r.key; });
  } catch (e) { die(e.message); }

  // The build number follows the content: the same content and key give the same number and the same files.
  const bh = createHash('sha256').update(exam).update(checkValue(master, exam));
  versions.forEach((v) => bh.update(JSON.stringify(papers[v])).update(JSON.stringify(keys[v])));
  const buildId = bh.digest('hex').slice(0, 12);

  mkdirSync(join(outDir, 'audio'), { recursive: true });
  const written = new Set();
  const put = (rel, data) => { writeFileSync(join(outDir, rel), data); written.add(rel); };
  versions.forEach((v) => {
    papers[v].build = buildId;
    put(`${v}.bin`, seal(paperKey(master, exam, v), Buffer.from(JSON.stringify(papers[v]), 'utf8')));
  });
  audioOut.forEach((a, id) => put(`audio/${id}.bin`, a.sealed));
  const keyFile = { exam, build: buildId, title: src.title || '', minutes: Number(src.minutes) || null,
                    check: checkValue(master, exam), versions: keys };
  put('key.json', JSON.stringify(keyFile) + '\n');
  const audioNames = {};
  audioOut.forEach((a, id) => { audioNames[id] = a.from; });
  put('source.bin', seal(sourceKey(master, exam), Buffer.from(JSON.stringify({ source: src, audio: audioNames }), 'utf8')));

  // Remove files from an earlier build that are no longer used.
  for (const rel of [...readdirSync(outDir).filter((f) => /\.(bin|json)$/.test(f)), ...readdirSync(join(outDir, 'audio')).map((f) => `audio/${f}`)]) {
    if (!written.has(rel)) unlinkSync(join(outDir, rel));
  }

  // Check the result by opening every file again.
  versions.forEach((v) => {
    const p = JSON.parse(open(paperKey(master, exam, v), readFileSync(join(outDir, `${v}.bin`))).toString('utf8'));
    if (p.version !== v || p.build !== buildId) die(`self-check failed for version ${v}`);
    if (JSON.stringify(p).match(/"(a|acc|ex)":/)) die(`self-check: an answer field leaked into the paper of version ${v}`);
  });
  audioOut.forEach((a, id) => {
    if (!open(audioKey(master, exam, id), readFileSync(join(outDir, `audio/${id}.bin`))).equals(a.bytes)) die('self-check failed for audio');
  });

  console.log(`Built exam "${exam}" (build ${buildId}) in ${outDir}`);
  versions.forEach((v) => {
    const k = keys[v];
    const total = k.sections.reduce((t, s) => t + s.outOf, 0);
    console.log(`  Version ${v}: ${k.qs.length} questions, ${total} marks (${k.sections.map((s) => `${s.title} ${s.outOf}`).join(', ')})`);
  });
  const totals = new Set(versions.map((v) => keys[v].sections.reduce((t, s) => t + s.outOf, 0)));
  if (totals.size > 1) console.log('  Note: the versions do not have the same number of marks.');
  console.log(`  ${audioOut.size} recording(s); exam length ${src.minutes || '(not set: 60 minutes unless set in the Sheet)'} minutes`);
  console.log('');
  console.log(newKey ? 'NEW Exam key (put it in the Settings tab of the exam Sheet, next to "Exam key"; keep it private):'
                     : 'Exam key (unchanged):');
  console.log('  ' + master);
}

// ---------------------------------------------------------------- unpack
function unpack(o) {
  const dir = resolve(o.unpack === true ? o._[0] || '' : o.unpack);
  const master = String(o.key || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(master)) die('--key must be the 64-digit Exam key');
  const keyFile = JSON.parse(readFileSync(join(dir, 'key.json'), 'utf8'));
  const exam = keyFile.exam;
  if (checkValue(master, exam) !== keyFile.check) die('this is not the key of this exam');
  const s = JSON.parse(open(sourceKey(master, exam), readFileSync(join(dir, 'source.bin'))).toString('utf8'));
  const to = resolve(o.to && o.to !== true ? o.to : join(process.cwd(), `${exam}-source`));
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, 'exam.json'), JSON.stringify(s.source, null, 1) + '\n');
  Object.entries(s.audio || {}).forEach(([id, from]) => {
    const out = join(to, from.replace(/^(\.\.\/)+/, ''));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, open(audioKey(master, exam, id), readFileSync(join(dir, `audio/${id}.bin`))));
  });
  console.log(`Unpacked "${exam}" to ${to} (exam.json and ${Object.keys(s.audio || {}).length} recording(s)).`);
  console.log('Audio paths in exam.json are as they were at build time; adjust them if the files were renamed.');
}

const o = args(process.argv.slice(2));
if (o.unpack) unpack(o);
else if (o._.length) build(o);
else {
  console.log('Usage:\n  node final/tools/build.mjs <source.json> [--exam <name>] [--key <64 hex>] [--out <folder>]\n' +
              '  node final/tools/build.mjs --unpack final/exams/<name> --key <64 hex> [--to <folder>]');
  process.exit(o.help ? 0 : 1);
}
