/* A small stand-in for the Google Apps Script services that final-exam.gs uses, so the server can run in Node
 * for the tests (tools/test/e2e.mjs). It is not a full emulation: only what the script calls.
 *
 * Like Google Sheets, values written to cells that are not formatted as text are read back as numbers when
 * they look like numbers, and a leading apostrophe marks text and is not part of the value.
 */
import vm from 'node:vm';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function loadGas(file, { fetch } = {}) {
  const RealDate = Date;
  let offset = 0;                                     // the tests can move the server's clock forward
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
    static now() { return RealDate.now() + offset; }
  }

  // ------------------------------------------------------------ Sheets
  const colNum = (s) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  function toCell(v, text) {
    if (v === null || v === undefined) return '';
    if (v instanceof RealDate || typeof v === 'number' || typeof v === 'boolean') return v;
    const s = String(v);
    if (s.startsWith("'")) return s.slice(1);
    if (text) return s;
    if (/^-?\d+(\.\d+)?$/.test(s.trim())) return Number(s);
    if (/^(true|false)$/i.test(s)) return /^true$/i.test(s);
    return s;
  }
  class Sheet {
    constructor(name) { this.name = name; this.rows = []; this.textCols = new Set(); this.textCells = new Set(); this.hidden = []; }
    getName() { return this.name; }
    isText(r, c) { return this.textCols.has(c) || this.textCells.has(r + ',' + c); }
    get(r, c) { const row = this.rows[r - 1]; const v = row ? row[c - 1] : undefined; return v === undefined ? '' : v; }
    set(r, c, v) { while (this.rows.length < r) this.rows.push([]); this.rows[r - 1][c - 1] = toCell(v, this.isText(r, c)); }
    getLastRow() {
      for (let r = this.rows.length; r >= 1; r--) if ((this.rows[r - 1] || []).some((v) => v !== '' && v !== undefined)) return r;
      return 0;
    }
    getRange(a, b, c, d) {
      if (typeof a === 'string') {
        const m = a.match(/^([A-Z]+):([A-Z]+)$/);
        if (!m) throw new Error('mock: unsupported A1 range ' + a);
        return new Range(this, 1, colNum(m[1]), 0, colNum(m[2]) - colNum(m[1]) + 1, true);
      }
      return new Range(this, a, b, c || 1, d || 1, false);
    }
    appendRow(vals) { const r = this.getLastRow() + 1; vals.forEach((v, i) => this.set(r, i + 1, v)); return this; }
    setFrozenRows() { return this; }
    setColumnWidth() { return this; }
    hideColumns(c, n) { this.hidden.push([c, n]); return this; }
    // For the tests: the sheet as objects keyed by the header row.
    records() {
      const head = this.rows[0] || [];
      return this.rows.slice(1).filter((r) => r && r.some((v) => v !== '' && v !== undefined)).map((r) => {
        const o = {}; head.forEach((h, i) => { o[h] = r[i] === undefined ? '' : r[i]; }); return o;
      });
    }
  }
  class Range {
    constructor(sh, r, c, nr, nc, wholeCols) { Object.assign(this, { sh, r, c, nr, nc, wholeCols }); }
    getValues() {
      if (this.r < 1 || this.c < 1 || this.nr < 1 || this.nc < 1) throw new Error('mock: bad range');
      const out = [];
      for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sh.get(this.r + i, this.c + j)); out.push(row); }
      return out;
    }
    setValues(v) {
      if (v.length !== this.nr || v.some((row) => row.length !== this.nc)) throw new Error(`mock: setValues size ${v.length}x${v[0] && v[0].length} for range ${this.nr}x${this.nc}`);
      v.forEach((row, i) => row.forEach((x, j) => this.sh.set(this.r + i, this.c + j, x)));
      return this;
    }
    setValue(x) { this.sh.set(this.r, this.c, x); return this; }
    setNumberFormat(f) {
      if (f !== '@') return this;
      for (let j = 0; j < this.nc; j++) {
        if (this.wholeCols) this.sh.textCols.add(this.c + j);
        else for (let i = 0; i < this.nr; i++) this.sh.textCells.add((this.r + i) + ',' + (this.c + j));
      }
      return this;
    }
    setFontWeight() { return this; }
  }
  const sheets = [];
  const ss = {
    getSheetByName: (n) => sheets.find((s) => s.name === n) || null,
    insertSheet: (n, i) => { const s = new Sheet(n); if (i === undefined) sheets.push(s); else sheets.splice(i, 0, s); return s; }
  };

  // ------------------------------------------------------------ Cache, Lock, Properties
  const cacheMap = new Map();
  const cache = {
    get: (k) => { const e = cacheMap.get(k); if (!e) return null; if (e.exp < RealDate.now() + offset) { cacheMap.delete(k); return null; } return e.v; },
    put: (k, v, ttl) => {
      v = String(v);
      if (v.length > 100 * 1024) throw new Error('mock: cache value too large');
      cacheMap.set(k, { v, exp: RealDate.now() + offset + Math.min(21600, ttl || 600) * 1000 });
    },
    getAll: (keys) => { const o = {}; keys.forEach((k) => { const v = cache.get(k); if (v !== null) o[k] = v; }); return o; },
    remove: (k) => { cacheMap.delete(k); },
    removeAll: (keys) => { keys.forEach((k) => cacheMap.delete(k)); }
  };
  const lock = { waitLock() {}, tryLock() { return true; }, releaseLock() {}, hasLock() { return true; } };
  const props = new Map();

  // ------------------------------------------------------------ Utilities and the rest
  const Charset = { UTF_8: 'UTF-8', US_ASCII: 'US-ASCII' };
  function formatDate(d, tz, fmt) {
    const parts = {};
    new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      .formatToParts(d).forEach((p) => { parts[p.type] = p.value; });
    return fmt.replace(/HH|mm|ss|MMM|d/g, (t) => ({ HH: parts.hour, mm: parts.minute, ss: parts.second, MMM: parts.month, d: parts.day }[t]));
  }
  const Utilities = {
    Charset,
    computeHmacSha256Signature(value, key, charset) {
      if (charset !== undefined && charset !== Charset.UTF_8) throw new Error('mock: only UTF-8');
      const buf = createHmac('sha256', Buffer.from(String(key), 'utf8')).update(String(value), 'utf8').digest();
      return [...buf].map((b) => (b > 127 ? b - 256 : b));          // Apps Script gives signed bytes
    },
    getUuid: () => randomUUID(),
    formatDate
  };
  const UrlFetchApp = {
    fetch(url) {
      const r = fetch ? fetch(url) : null;
      return { getResponseCode: () => (r ? r.code : 404), getContentText: () => (r ? r.text : 'not found') };
    }
  };
  const ContentService = {
    MimeType: { JSON: 'application/json', TEXT: 'text/plain' },
    createTextOutput(t) { return { content: t, mime: 'text/plain', setMimeType(m) { this.mime = m; return this; }, getContent() { return this.content; } }; }
  };

  const context = vm.createContext({
    Date: FakeDate, JSON, Math, Number, String, Object, Array, RegExp, Error, isFinite, parseInt, encodeURIComponent,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    CacheService: { getScriptCache: () => cache },
    LockService: { getScriptLock: () => lock },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => { props.set(k, String(v)); } }) },
    Utilities, UrlFetchApp, ContentService
  });
  vm.runInContext(readFileSync(file, 'utf8'), context, { filename: file });

  const call = (name, ...a) => context[name](...a);
  return {
    context,
    sheet: (n) => ss.getSheetByName(n),
    cache: cacheMap,
    advance(ms) { offset += ms; },
    now: () => RealDate.now() + offset,
    setup: () => call('setup'),
    post: (body) => JSON.parse(call('doPost', { postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).getContent()),
    get: (p) => { const out = call('doGet', { parameter: p }); return out.getContent(); },
    setSetting(label, value) {
      const sh = ss.getSheetByName('Settings');
      const r = sh.rows.findIndex((row) => row && String(row[0]).toLowerCase() === label.toLowerCase()) + 1;
      if (!r) throw new Error('no setting ' + label);
      sh.set(r, 2, value);
      cacheMap.delete('settings');
    },
    setRoster(rows) {
      const sh = ss.getSheetByName('Roster');
      sh.rows = sh.rows.slice(0, 1);
      rows.forEach((r) => sh.appendRow(r));
      cacheMap.delete('roster');
    }
  };
}
