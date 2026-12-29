/*
  Code Timer: the timing rules
  ----------------------------
  Pure functions, no page: code-timer.html draws what these return, and
  test/codetimer.test.js checks them against a made-up clock. Times are in
  milliseconds, and `now` is always passed in.

  ADULT cardiac arrest only. The order of care is the ACLS adult cardiac
  arrest algorithm; doses and limits are the Linn County 2026 protocols
  (PDF pages 111-113, 118, 143 and 151):
  - CPR in 2-minute cycles, then a rhythm check and a new compressor.
  - Shockable (VF/pVT): shock at maximum energy, CPR straight away.
    Epinephrine 1 mg after shock 2, then every 3-5 min. Amiodarone 300 mg or
    lidocaine 1-1.5 mg/kg after shock 3. Amiodarone 150 mg may be given once,
    5 min later. Lidocaine 0.5-0.75 mg/kg may repeat every 5-10 min, to a
    total of 3 mg/kg.
  - Non-shockable (PEA/asystole): epinephrine as soon as possible, then every
    3-5 min, and look for the cause.
  - The Linn protocol gives the first epinephrine as soon as there is IV/IO
    access, with no shock count. The ACLS count drives the prompt; the button
    always works.

  A run: { v, startedAt, events: [{ t, type, value }], endedAt, said, hts }
    type   rhythm (value shockable | nonshockable | rosc), shock, epi, amio,
           lido, access, airway, etco2 (value mmHg), rearrest
    said   keys of the cues already spoken, so none repeats
    hts    ids of the reversible causes ticked off
  Nothing is refused here: the log is what the crew did.
*/
(function (root, factory) {
  var M = factory();
  if (typeof module === 'object' && module.exports) module.exports = M;
  else root.CodeTimer = M;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MIN = 60000;
  var T = {
    cycle: 2 * MIN, soon: 15000,
    epiMin: 3 * MIN, epiMax: 5 * MIN,
    antiRepeat: 5 * MIN,   // amiodarone 150 mg "in 5 minutes"; lidocaine every 5-10
    mech: 20 * MIN,        // mechanical CPR device may be placed
    tor: 25 * MIN          // field TOR: 25 min unwitnessed, 40 witnessed
  };

  // PDF pages 112-113. Acidosis is in ACLS but not in the Linn treatment table.
  var HTS = [
    { id: 'hypoxia', name: 'Hypoxia', tx: '100% oxygen. Check airway, ventilation and SGA/ET placement.' },
    { id: 'hypovolemia', name: 'Hypovolemia', tx: 'Normal saline 500 mL IV/IO bolus. Repeat for response.' },
    { id: 'hypothermia', name: 'Hypothermia', tx: 'Rewarm. Withhold medications until core temp is above 86\u00b0F (30\u00b0C).' },
    { id: 'potassium', name: 'Hyperkalemia / dialysis', tx: 'Calcium chloride 1 g IV/IO push, early. Flush the line well, then sodium bicarbonate 1 mEq/kg.' },
    { id: 'hydrogen', name: 'Hydrogen ion (acidosis)', tx: 'Good CPR and ventilation. No separate treatment is listed in the Linn table.' },
    { id: 'glucose', name: 'Hypoglycemia', tx: 'Dextrose 10%: 25 g (250 mL) IV/IO.' },
    { id: 'tension', name: 'Tension pneumothorax', tx: 'Needle decompression: 2nd ICS midclavicular, or 4th ICS anterior axillary line.' },
    { id: 'tamponade', name: 'Tamponade', tx: 'Rapid transport. No field treatment.' },
    { id: 'tca', name: 'TCA overdose', tx: 'Sodium bicarbonate 1\u20132 mEq/kg IV/IO for a widened QRS.' },
    { id: 'toxins', name: 'Other toxins', tx: 'Identify the agent and treat by its protocol.' },
    { id: 'pulmonary', name: 'Thrombosis (pulmonary)', tx: 'Rapid transport. Think of it with recent immobility.' },
    { id: 'coronary', name: 'Thrombosis (coronary)', tx: 'Treat as ACS/STEMI. Rapid transport for the cath lab after ROSC.' }
  ];

  function fmt(ms) {
    var s = Math.max(0, Math.floor((ms || 0) / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }

  function newRun(now) { return { v: 1, startedAt: now, events: [], endedAt: null, said: [], hts: [] }; }
  function log(run, type, value, now) {
    var e = { t: now, type: type };
    if (value != null) e.value = value;
    run.events.push(e);
    return e;
  }
  function undo(run) { return run.events.pop() || null; }
  // A tap that came late: move the last event back, or the start if nothing is
  // logged yet. Never past the event before it. Returns how far it moved.
  function earlier(run, ms) {
    var n = run.events.length;
    if (!n) { run.startedAt -= ms; return ms; }
    var e = run.events[n - 1], floor = n > 1 ? run.events[n - 2].t : run.startedAt, by = Math.min(ms, e.t - floor);
    e.t -= by;
    return by;
  }
  function end(run, now) { if (!run.endedAt) run.endedAt = now; return run; }

  // The lidocaine dose for a dose number, in mg when the weight is known
  function lidoDose(n, kg) {
    var lo = n === 1 ? 1 : 0.5, hi = n === 1 ? 1.5 : 0.75;
    var perKg = n === 1 ? '1\u20131.5 mg/kg' : '0.5\u20130.75 mg/kg';
    return kg > 0 ? Math.round(lo * kg) + '\u2013' + Math.round(hi * kg) + ' mg (' + perKg + ', ' + kg + ' kg)' : perKg;
  }

  // Everything the screen needs, worked out from the events. kg is optional.
  function state(run, now, kg) {
    var s = {
      now: now, kg: kg || null, elapsed: (run.endedAt || now) - run.startedAt, ended: !!run.endedAt,
      phase: 'first-check',          // first-check | shock-now | cpr | rosc
      path: null, cprFrom: run.startedAt, cycleStart: null, shockCalledAt: null,
      rosc: null, everRosc: false, arrests: 1, shocks: 0, shocksThis: 0, lastShock: null,
      epi: { count: 0, n: 0, last: null, firstDueAt: null },
      amio: { count: 0, last: null, shocksAt: 0 }, lido: { count: 0, last: null, shocksAt: 0 },
      access: null, airway: null, etco2: []
    };
    var E = s.epi, A = s.amio, L = s.lido;
    run.events.forEach(function (e) {
      switch (e.type) {
        case 'rhythm':
          if (e.value === 'rosc') { s.phase = 'rosc'; s.rosc = e.t; s.everRosc = true; s.cycleStart = null; s.shockCalledAt = null; }
          else if (e.value === 'shockable') { s.path = 'shockable'; s.phase = 'shock-now'; s.shockCalledAt = e.t; s.cycleStart = null; }
          else {
            s.path = 'nonshockable'; s.phase = 'cpr'; s.cycleStart = e.t; s.shockCalledAt = null;
            if (E.n === 0 && E.firstDueAt == null) E.firstDueAt = e.t;
          }
          break;
        case 'shock':
          s.shocks++; s.shocksThis++; s.lastShock = e.t;
          s.path = 'shockable'; s.phase = 'cpr'; s.cycleStart = e.t; s.shockCalledAt = null;
          if (s.shocksThis >= 2 && E.n === 0 && E.firstDueAt == null) E.firstDueAt = e.t;
          break;
        case 'epi': E.count++; E.n++; E.last = e.t; break;
        case 'amio': A.count++; A.last = e.t; A.shocksAt = s.shocks; break;
        case 'lido': L.count++; L.last = e.t; L.shocksAt = s.shocks; break;
        case 'access': if (s.access == null) s.access = e.t; break;
        case 'airway': if (s.airway == null) s.airway = e.t; break;
        case 'etco2': s.etco2.push({ t: e.t, v: +e.value }); break;
        case 'rearrest':
          s.arrests++; s.phase = 'first-check'; s.cprFrom = e.t; s.cycleStart = null; s.path = null;
          s.shocksThis = 0; E.n = 0; E.firstDueAt = null;
          break;
      }
    });
    var arrest = s.arrest = !s.ended && s.phase !== 'rosc';
    s.cycleElapsed = s.phase === 'cpr' ? now - s.cycleStart : null;
    s.cycleLeft = s.phase === 'cpr' ? T.cycle - s.cycleElapsed : null;

    // Epinephrine. After a re-arrest the count starts over, but a dose given
    // less than 3 minutes ago still holds the next one back.
    E.since = E.last != null ? now - E.last : null;
    if (!arrest) E.status = 'paused';
    else if (E.since != null && E.since < T.epiMin && (E.n > 0 || E.firstDueAt != null)) { E.status = 'wait'; E.dueIn = T.epiMin - E.since; }
    else if (E.n === 0) {
      if (E.firstDueAt != null) { E.status = 'first'; E.dueFor = now - Math.max(E.firstDueAt, E.last != null ? E.last + T.epiMin : 0); }
      else if (s.path === 'shockable') { E.status = 'after-shock-2'; E.shocksToGo = Math.max(1, 2 - s.shocksThis); }
      else E.status = 'wait-rhythm';
    }
    else if (E.since < T.epiMax) E.status = 'due';
    else E.status = 'overdue';

    // The antiarrhythmic: one agent, after shock 3
    var vf = arrest && s.path === 'shockable';
    s.antiDue = vf && s.shocks >= 3 && !A.count && !L.count;
    s.amioAgain = vf && A.count === 1 && !L.count && s.shocks > A.shocksAt && now - A.last >= T.antiRepeat;
    // 1.5 + 0.75 + 0.75 mg/kg reaches the 3 mg/kg limit
    s.lidoAgain = vf && L.count >= 1 && L.count < 3 && !A.count && s.shocks > L.shocksAt && now - L.last >= T.antiRepeat;
    s.lastEtco2 = s.etco2.length ? s.etco2[s.etco2.length - 1] : null;
    s.next = nextSteps(s);
    s.cues = cues(s, run);
    return s;
  }

  // Most urgent first: [{ id, text, tone }]. tone: now | soon | info. No text
  // holds a countdown, so a screen reader hears a step once. Keep a step that
  // can lead the list under 60 characters: the Next box is a fixed two lines, so
  // the buttons under it never move.
  function nextSteps(s) {
    var out = [], E = s.epi, iv = s.access == null ? ' Get IV/IO.' : '';
    function add(id, tone, text) { out.push({ id: id, tone: tone, text: text }); }
    if (s.ended) return out;
    if (s.phase === 'rosc') {
      add('rosc', 'info', 'ROSC. Keep a hand on the femoral pulse.');
      add('rosc-care', 'info', 'SpO2 94\u201398%, not 100. ETCO2 35\u201345. 12-lead now. Check glucose.');
      return out;
    }
    if (s.phase === 'first-check') add('first', 'now', 'Compressions now. Pads on, then check the rhythm.');
    if (s.phase === 'shock-now') add('shock', 'now', 'Shock at max energy, then straight back to CPR.');
    if (s.phase === 'cpr' && s.cycleLeft <= 0) add('check', 'now', 'Rhythm check. Switch compressors.');
    if (s.phase === 'cpr' && s.cycleLeft > 0 && s.cycleLeft <= T.soon) add('soon', 'soon', 'Rhythm check coming. Pre-charge, next compressor ready.');
    if (E.status === 'overdue') add('epi-over', 'now', 'Epinephrine 1 mg is overdue.' + iv);
    if (E.status === 'first') add('epi-first', 'now', 'Epinephrine 1 mg now.' + iv);
    if (s.antiDue) add('anti', 'now', 'Amiodarone 300 mg or lidocaine ' + lidoDose(1, s.kg).split(' (')[0] + '. Not both.');
    if (E.status === 'due') add('epi-due', 'now', 'Epinephrine 1 mg is due.' + iv);
    if (s.amioAgain) add('amio2', 'soon', 'Still shockable: amiodarone 150 mg may be given once.');
    if (s.lidoAgain) add('lido2', 'soon', 'Still shockable: lidocaine ' + lidoDose(2, s.kg).split(' (')[0] + ' may repeat.');
    if (s.lastEtco2) {
      var prev = s.etco2.length > 1 ? s.etco2[s.etco2.length - 2].v : null;
      if (s.lastEtco2.v < 10) add('etco2-low', 'soon', 'ETCO2 is under 10. Improve compressions.');
      else if (prev != null && s.lastEtco2.v - prev >= 10) add('etco2-rise', 'info', 'ETCO2 jumped: possible ROSC. Pulse at the next check.');
    }
    if (s.path) add('hts', 'info', 'Look for a cause: H\u2019s and T\u2019s.');
    if (s.airway == null && s.path) add('airway', 'info', 'SGA with BVM, 10 breaths a minute. Don\u2019t stop compressions to place it.');
    if (s.elapsed >= T.tor && !s.everRosc && s.path === 'nonshockable') add('tor', 'info', '25 minutes in. Field termination needs every criterion met: 25 minutes if unwitnessed, 40 if witnessed. Open the TOR list.');
    else if (s.elapsed >= T.mech) add('mech', 'info', '20 minutes in. A mechanical CPR device may be placed.');
    if (s.phase === 'cpr') add('cpr', 'info', '100\u2013120 a minute, 2\u20132.4 inches deep, full recoil.');
    return out;
  }

  // What to say aloud. A missed rhythm check is repeated every 30 seconds and
  // missed epinephrine every minute, up to three times each. Otherwise once: [{ key, say }]. The key names the moment.
  function cues(s, run) {
    var out = [], E = s.epi, said = run.said || [];
    function add(key, say) { if (said.indexOf(key) < 0) out.push({ key: key, say: say }); }
    function again(late, every) { return '#' + Math.min(3, Math.floor(late / every)); }
    if (s.ended) return out;
    if (s.phase === 'rosc') add('rosc@' + s.rosc, 'Pulse back. Post arrest care.');
    if (s.phase === 'first-check') add('first@' + s.cprFrom, 'Start compressions. Pads on, then check the rhythm.');
    if (s.phase === 'shock-now') add('shock@' + s.shockCalledAt, 'Shock, then straight back on the chest.');
    if (s.phase === 'cpr' && s.cycleLeft > 0 && s.cycleLeft <= T.soon) add('soon@' + s.cycleStart, 'Rhythm check in ' + (T.soon / 1000) + ' seconds. Pre-charge. Next compressor, get ready.');
    if (s.phase === 'cpr' && s.cycleLeft <= 0) add('check@' + s.cycleStart + again(-s.cycleLeft, 30000), 'Rhythm check. Switch compressors.');
    if (E.status === 'first') add('epi-first@' + E.firstDueAt + again(E.dueFor, 60000), 'Epinephrine now.');
    if (E.status === 'due') add('epi-due@' + E.last, 'Epinephrine is due.');
    if (E.status === 'overdue') add('epi-over@' + E.last + again(E.since - T.epiMax, 60000), 'Epinephrine is overdue.');
    if (s.antiDue) add('anti@' + s.arrests, 'Amiodarone or lidocaine is due.');
    return out;
  }

  function label(e, n) {
    switch (e.type) {
      case 'rhythm': return e.value === 'rosc' ? 'ROSC: pulse back' : e.value === 'shockable' ? 'Rhythm: shockable (VF/pVT)' : 'Rhythm: non-shockable (PEA/asystole)';
      case 'shock': return 'Shock ' + n;
      case 'epi': return 'Epinephrine 1 mg IV/IO (dose ' + n + ')';
      case 'amio': return n === 1 ? 'Amiodarone 300 mg IV/IO' : n === 2 ? 'Amiodarone 150 mg IV/IO' : 'Amiodarone (dose ' + n + ')';
      case 'lido': return 'Lidocaine IV/IO (dose ' + n + ', ' + (n === 1 ? '1\u20131.5' : '0.5\u20130.75') + ' mg/kg)';
      case 'access': return n === 1 ? 'IV/IO access' : 'IV/IO access (' + n + ')';
      case 'airway': return n === 1 ? 'Advanced airway placed' : 'Advanced airway placed (' + n + ')';
      case 'etco2': return 'ETCO2 ' + e.value + ' mmHg';
      case 'rearrest': return 'Re-arrest: compressions restarted';
      default: return String(e.type);
    }
  }
  // [{ at (clock time, ms), t (from the start), text }]
  function timeline(run) {
    var n = {}, t0 = run.startedAt, out = [{ at: t0, t: 0, text: 'Code started' }];
    run.events.forEach(function (e) {
      n[e.type] = (n[e.type] || 0) + 1;
      out.push({ at: e.t, t: e.t - t0, text: label(e, n[e.type]) });
    });
    if (run.endedAt) out.push({ at: run.endedAt, t: run.endedAt - t0, text: 'Timer ended' });
    return out;
  }

  return { T: T, HTS: HTS, fmt: fmt, newRun: newRun, log: log, undo: undo, earlier: earlier, end: end, lidoDose: lidoDose, state: state, timeline: timeline };
});
