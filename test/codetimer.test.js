// Code Timer rules, on a made-up clock. Order of care: ACLS adult cardiac
// arrest. Doses and limits: Linn County 2026 protocols.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../code-timer.js');

const at = (m, s = 0) => (m * 60 + s) * 1000 + 1e12;
const run = evs => { const r = M.newRun(at(0)); evs.forEach(([t, type, v]) => M.log(r, type, v, t)); return r; };
const st = (evs, now, kg) => M.state(run(evs), now, kg);
const ids = s => s.next.map(x => x.id);
const VF3 = [[at(1), 'rhythm', 'shockable'], [at(1), 'shock'], [at(3), 'rhythm', 'shockable'], [at(3), 'shock'],
  [at(3, 20), 'epi'], [at(5), 'rhythm', 'shockable'], [at(5), 'shock']];

test('a new code asks for compressions and a rhythm check, no drugs', () => {
  const s = st([], at(0, 30));
  assert.equal(s.next[0].id, 'first');
  assert.equal(s.epi.status, 'wait-rhythm');
});

test('non-shockable: epinephrine at once, no shock, no antiarrhythmic', () => {
  const s = st([[at(1), 'rhythm', 'nonshockable']], at(1, 5));
  assert.equal(s.next[0].id, 'epi-first');
  assert.ok(ids(s).includes('hts'));
  assert.equal(s.antiDue, false);
});

test('shockable: shock first, epinephrine after shock 2, antiarrhythmic after shock 3', () => {
  assert.equal(st(VF3.slice(0, 1), at(1, 2)).next[0].id, 'shock');
  assert.equal(st(VF3.slice(0, 2), at(1, 30)).epi.status, 'after-shock-2');
  const two = st(VF3.slice(0, 4), at(3, 5));
  assert.equal(two.epi.status, 'first');
  assert.equal(two.antiDue, false);
  const three = st(VF3, at(5, 5));
  assert.equal(three.antiDue, true);
  assert.match(three.next[0].text, /Amiodarone 300 mg or lidocaine 1–1\.5 mg\/kg\. Not both/);
});

test('CPR cycle: warning at 15 seconds, check at 2 minutes, restarts from the shock', () => {
  const e = [[at(1), 'rhythm', 'nonshockable'], [at(1, 5), 'epi']];
  assert.ok(!ids(st(e, at(2, 44))).includes('soon'));
  assert.equal(st(e, at(2, 45)).next[0].id, 'soon');
  assert.equal(st(e, at(3)).next[0].id, 'check');
  assert.equal(st([[at(1), 'rhythm', 'shockable'], [at(1, 12), 'shock']], at(1, 12)).cycleLeft, 120000);
});

test('epinephrine: wait to 3 minutes, due to 5, then overdue', () => {
  const e = [[at(1), 'rhythm', 'nonshockable'], [at(2), 'epi']];
  assert.equal(st(e, at(4, 59)).epi.status, 'wait');
  assert.equal(st(e, at(5)).epi.status, 'due');
  assert.equal(st(e, at(6, 59)).epi.status, 'due');
  assert.equal(st(e, at(7)).epi.status, 'overdue');
});

test('amiodarone 150 mg once, only after 5 minutes and another shock', () => {
  const e = VF3.concat([[at(5, 30), 'amio']]);
  assert.equal(st(e, at(11)).amioAgain, false, 'no further shock');
  const f = e.concat([[at(7), 'shock']]);
  assert.equal(st(f, at(10, 29)).amioAgain, false, 'under 5 minutes');
  assert.equal(st(f, at(10, 30)).amioAgain, true);
  assert.equal(st(f.concat([[at(11), 'amio'], [at(12), 'shock']]), at(20)).amioAgain, false, 'never a third');
});

test('lidocaine: repeats at 5 minutes, stops at the 3 mg/kg limit, never prompts with amiodarone', () => {
  const e = VF3.concat([[at(5, 30), 'lido'], [at(7), 'shock']]);
  assert.equal(st(e, at(10, 29)).lidoAgain, false);
  assert.equal(st(e, at(10, 30)).lidoAgain, true);
  assert.equal(st(e, at(10, 30)).antiDue, false);
  const three = e.concat([[at(11), 'lido'], [at(12), 'shock'], [at(17), 'lido'], [at(18), 'shock']]);
  assert.equal(st(three, at(30)).lidoAgain, false);
  assert.equal(st(e.concat([[at(8), 'amio'], [at(9), 'shock']]), at(20)).lidoAgain, false);
  assert.equal(M.lidoDose(1, 80), '80–120 mg (1–1.5 mg/kg, 80 kg)');
  assert.equal(M.lidoDose(2, 80), '40–60 mg (0.5–0.75 mg/kg, 80 kg)');
});

test('ROSC stops the prompts; a re-arrest restarts them but respects a recent dose', () => {
  const e = [[at(1), 'rhythm', 'nonshockable'], [at(2), 'epi'], [at(3), 'rhythm', 'rosc']];
  assert.deepEqual(ids(st(e, at(20))), ['rosc', 'rosc-care']);
  const r = e.concat([[at(3, 30), 'rearrest'], [at(4), 'rhythm', 'nonshockable']]);
  assert.equal(st(r, at(4, 5)).epi.status, 'wait');
  assert.equal(st(r, at(5)).epi.status, 'first');
  assert.equal(st(r, at(5)).epi.dueFor, 0);
});

test('termination note: 25 minutes, non-shockable, no ROSC at any point', () => {
  const ns = [[at(1), 'rhythm', 'nonshockable']];
  assert.ok(!ids(st(ns, at(24, 59))).includes('tor'));
  assert.ok(ids(st(ns, at(25))).includes('tor'));
  assert.ok(!ids(st([[at(1), 'rhythm', 'rosc'], [at(2), 'rearrest']].concat([[at(3), 'rhythm', 'nonshockable']]), at(30))).includes('tor'));
  assert.ok(!ids(st(VF3, at(30))).includes('tor'));
});

test('ETCO2 under 10 asks for better compressions; a jump suggests ROSC', () => {
  const e = [[at(1), 'rhythm', 'nonshockable'], [at(2), 'etco2', 8]];
  assert.ok(ids(st(e, at(2, 5))).includes('etco2-low'));
  assert.ok(ids(st(e.concat([[at(2, 30), 'etco2', 30]]), at(2, 35))).includes('etco2-rise'));
});

test('undo, cues once, and the timeline', () => {
  const r = run(VF3);
  assert.equal(M.undo(r).type, 'shock');
  assert.equal(M.state(r, at(5, 1)).phase, 'shock-now');
  const s = M.state(r, at(5, 1)); assert.ok(s.cues.length);
  r.said = s.cues.map(c => c.key);
  assert.equal(M.state(r, at(5, 2)).cues.length, 0);
  M.end(r, at(6));
  const tl = M.timeline(r);
  assert.deepEqual([tl[0].text, tl[2].text, tl.at(-1).text], ['Code started', 'Shock 1', 'Timer ended']);
  assert.equal(M.state(r, at(9)).elapsed, 360000);
  assert.equal(M.fmt(3661000), '1:01:01');
});

test('a late tap can be moved back, but never past the one before it', () => {
  const r = M.newRun(at(1));
  assert.equal(M.earlier(r, 30000), 30000);
  assert.equal(r.startedAt, at(0, 30));
  M.log(r, 'rhythm', 'nonshockable', at(1)); M.log(r, 'epi', null, at(1, 40));
  M.earlier(r, 30000);
  assert.equal(M.state(r, at(2, 10)).epi.since, 60000);
  assert.equal(M.earlier(r, 30000), 10000);
  assert.equal(M.earlier(r, 30000), 0);
});

test('a missed rhythm check is said again every 30 seconds, then goes quiet', () => {
  const r = run([[at(1), 'rhythm', 'nonshockable'], [at(1, 1), 'epi']]);
  let n = 0;
  for (let t = 0; t < 300; t++) {
    const c = M.state(r, at(3, t)).cues; c.forEach(x => r.said.push(x.key));
    n += c.filter(x => /^check@/.test(x.key)).length;
  }
  assert.equal(n, 4);
});

test('every step that can lead fits the two-line Next box', () => {
  const runs = [[], VF3.slice(0, 1), VF3.slice(0, 4), VF3, VF3.concat([[at(5, 30), 'lido'], [at(7), 'shock']]), VF3.concat([[at(5, 30), 'amio'], [at(7), 'shock']]),
    [[at(1), 'rhythm', 'nonshockable']], [[at(1), 'rhythm', 'nonshockable'], [at(2), 'etco2', 8], [at(2, 1), 'epi']], [[at(1), 'rhythm', 'nonshockable'], [at(2), 'etco2', 12], [at(2, 1), 'epi'], [at(2, 2), 'etco2', 40]], [[at(1), 'rhythm', 'rosc']]];
  for (const e of runs) for (let sec = 0; sec < 1800; sec += 5) {
    const t = at(0, sec); if (e.length && t < e.at(-1)[0]) continue;
    const s = st(e, t, 120); assert.ok(s.next[0].text.length <= 60, s.next[0].text);
  }
});

test('it is saved for offline, gated, and first on Home', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const sw = read('sw.js'), page = read('code-timer.html'), app = read('app.js');
  assert.ok(sw.includes("'./code-timer.html'") && sw.includes("'./code-timer.js'"));
  assert.match(page, /<head>\s*<script src="auth-gate\.js"><\/script>/);
  assert.ok(app.indexOf('h+=codeTimerCard()') > 0 && app.indexOf('h+=codeTimerCard()') < app.indexOf('class="dmo-card"'));
});
