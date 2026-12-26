/* The Exit Sequence.
   A 31-room maze in 7 rows. Every room holds one multiple-choice maths question (or a Surprise Room);
   what the player answers becomes numbers they must recall, room by room, while walking back out. */
(() => {
  'use strict';

  // ── rules ──
  const ROWS = [1, 3, 3, 5, 5, 7, 7];
  const VAL = [1000, 2000, 2000, 5000, 10000, 20000, 30000];
  const JACKPOT = 150000;
  const Q_TIME = 35;            // seconds per question, viewing time included
  const SURPRISE_INPUT = 35;    // seconds to type the numbers back
  const FLASH_MS = 900;
  const CUBIC_CHANCE = 0.0075;  // per question room in rows 6 and 7
  const EXP_CHANCE = 1 / 50000; // the same, for the integral with e^f(x) in it
  const GRAPH_SEC = 10;         // the cubic's graph is gone after this; the question stays
  const EXIT_PER_ROOM = 10;     // seconds
  const WRONG_RECALL = 3;       // seconds lost per wrong recall
  const ROW_NAMES = ['Phép tính', 'Nhớ chữ số', 'Nhớ chữ số', 'Hàm số', 'Hàm số', 'Phép nhân', 'Tích phân'];

  // ── randomness (seeded with ?seed= for reproducible games) ──
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const params = new URLSearchParams(location.search);
  let rng = mulberry32(Date.now() >>> 0);
  const R = () => rng();
  const ri = (a, b) => a + Math.floor(R() * (b - a + 1));
  const pick = (arr) => arr[Math.floor(R() * arr.length)];
  const shuffle = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  // ── helpers ──
  const $ = (s, el = document) => el.querySelector(s);
  const fmt = (n) => Math.round(n).toLocaleString('vi-VN');
  const grp = (s) => String(s).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const tex = (s) => (window.katex ? katex.renderToString(s, { throwOnError: false }) : esc(s));
  const LETTERS = 'ABCDE';
  const stage = $('#stage');
  const mazeEl = $('#maze');
  const door = $('#door');
  const note = $('#mazeNote');

  // ── sound: a few short beeps ──
  let actx = null;
  function beep(freq, ms, type = 'sine', vol = 0.06) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = type; o.frequency.value = freq; g.gain.value = vol;
      o.connect(g); g.connect(actx.destination);
      o.start(); g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + ms / 1000); o.stop(actx.currentTime + ms / 1000);
    } catch (e) { /* no audio */ }
  }
  const sfx = {
    good: () => { beep(660, 120); setTimeout(() => beep(990, 160), 110); },
    bad: () => beep(170, 380, 'square', 0.04),
    klaxon: () => { beep(220, 260, 'sawtooth', 0.05); setTimeout(() => beep(180, 300, 'sawtooth', 0.05), 260); },
    tick: () => beep(1200, 40, 'sine', 0.03),
    flash: () => beep(880, 60, 'triangle', 0.03),
  };

  // ── timers: everything goes through here so an abort can stop it all ──
  const timers = new Set();
  function later(fn, ms) { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; }
  function every(fn, ms) { const id = setInterval(fn, ms); timers.add(id); return id; }
  function clearAll() { timers.forEach((id) => { clearTimeout(id); clearInterval(id); }); timers.clear(); }

  // ── game state ──
  let G = null;
  const id = (r, c) => r + '-' + c;
  const roomName = (rid) => { const [r, c] = rid.split('-').map(Number); return 'Hàng ' + (r + 1) + ', phòng ' + (c + 1); };

  function newGame() {
    const seed = params.get('seed');
    rng = mulberry32(seed ? Number(seed) || hashStr(seed) : (Date.now() ^ (Math.random() * 1e9)) >>> 0);
    const rooms = {};
    ROWS.forEach((n, r) => { for (let c = 0; c < n; c++) rooms[id(r, c)] = { row: r, col: c, kind: 'q', value: VAL[r] }; });
    const jr = ri(5, 6); rooms[id(jr, ri(0, ROWS[jr] - 1))].kind = 'jackpot';
    let placed = 0;
    while (placed < 2) {
      const r = ri(1, 6), rid = id(r, ri(0, ROWS[r] - 1));
      if (rooms[rid].kind === 'q') { rooms[rid].kind = 'surprise'; placed++; }
    }
    Object.values(rooms).forEach((m) => { if (m.row >= 5 && m.kind !== 'surprise') m.cubic = params.get('cubic') === 'exp' || R() < EXP_CHANCE ? 'exp' : params.has('cubic') || R() < CUBIC_CHANCE; });
    G = {
      phase: 'maze', rooms, money: 0, path: [], el: {}, row: -1, cur: null,
      closed: [], stuck: false, // closed: rooms shut by wrong answers, for the rest of the game offer: 0, offerTaken: false, exit: null,
    };
  }
  function hashStr(s) { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; }

  function setPhase(p) {
    G && (G.phase = p);
    document.body.className = 'phase-' + p;
  }

  // ── maze ──
  function moves() {
    if (!G.cur) return [id(0, 0)];
    const out = [];
    for (let c = 0; c < ROWS[G.row]; c++) out.push(id(G.row, c));
    if (G.row + 1 < ROWS.length) for (let c = 0; c < ROWS[G.row + 1]; c++) out.push(id(G.row + 1, c));
    return out.filter((rid) => !G.path.includes(rid) && !G.closed.includes(rid));
  }

  function drawMaze() {
    mazeEl.innerHTML = '';
    const exitMode = G && G.phase === 'exit';
    const open = G && G.phase === 'maze' ? moves() : [];
    ROWS.forEach((n, r) => {
      const row = document.createElement('div');
      row.className = 'row';
      const prize = document.createElement('span');
      prize.className = 'prize'; prize.textContent = fmt(VAL[r]); prize.setAttribute('aria-hidden', 'true');
      row.appendChild(prize);
      for (let c = 0; c < n; c++) {
        const rid = id(r, c);
        const b = document.createElement('button');
        b.className = 'room'; b.dataset.id = rid; b.type = 'button';
        if (c === 0) b.style.gridColumnStart = 2 + (7 - n) / 2; // every row is centred on the same 7 columns
        let state = '';
        if (!G) { b.disabled = true; }
        else if (exitMode) {
          b.classList.add('dark');
          b.disabled = G.exit.stage !== 'move';
          if (rid === G.exit.at) { b.classList.add('current'); state = ', bạn đang đứng đây'; }
          if (G.exit.done.includes(rid)) b.classList.add('revealed');
          b.textContent = rid === G.exit.at ? '●' : '';
        } else {
          if (G.path.includes(rid)) { b.classList.add('visited'); b.textContent = String(G.path.indexOf(rid) + 1); state = ', đã qua, thứ ' + b.textContent; }
          if (rid === G.cur) { b.classList.add('current'); state = ', bạn đang đứng đây'; }
          if (open.includes(rid)) { b.classList.add('open'); state = ', vào được'; }
          if (G.closed.includes(rid)) { b.classList.add('closed'); state = ', bị chặn'; }
          if (!open.includes(rid)) b.disabled = true;
        }
        b.setAttribute('aria-label', roomName(rid) + state);
        row.appendChild(b);
      }
      mazeEl.appendChild(row);
    });
    door.classList.toggle('open', !!(exitMode && G.exit.stage === 'move' && G.exit.idx === 0));
    door.disabled = !(exitMode && G.exit.stage === 'move');
    $('#money').textContent = fmt(G ? G.money : 0);
    $('#roomCount').textContent = G ? G.path.length : 0;
    $('#exitBtn').disabled = !(G && G.phase === 'maze' && G.path.length > 0);
  }

  mazeEl.addEventListener('click', (e) => {
    const b = e.target.closest('.room'); if (!b || !G) return;
    if (G.phase === 'maze' && moves().includes(b.dataset.id)) enterRoom(b.dataset.id);
    else if (G.phase === 'exit') exitPick(b.dataset.id, b);
  });
  door.addEventListener('click', () => { if (G && G.phase === 'exit') exitPick('door', door); });

  function enterRoom(rid) {
    const room = G.rooms[rid];
    G.row = room.row; G.cur = rid; G.path.push(rid);
    note.textContent = ''; note.className = 'mazeNote';
    setPhase('room'); drawMaze();
    roomIntro(rid);
  }

  function roomIntro(rid) {
    const room = G.rooms[rid];
    const label = room.kind === 'surprise' ? 'Surprise Room' : (room.kind === 'jackpot' ? 'Câu hỏi đặc biệt' : kindName(room));
    const val = room.kind === 'surprise' ? 'Phòng này không có tiền.' : `Đúng thì được <b>${fmt(room.kind === 'jackpot' ? JACKPOT : room.value)}</b>.`;
    stage.innerHTML = `<div class="card">
      <h2>${label}</h2>
      <p class="lead">${introText(room)} ${val}</p>
      <button class="btn primary big" id="goBtn">Sẵn sàng</button></div>`;
    $('#goBtn').focus();
    $('#goBtn').onclick = () => (room.kind === 'surprise' ? runSurprise(rid) : runQuestion(rid));
  }
  const kindName = (room) => (room.cubic ? 'Đồ thị bậc ba' : ROW_NAMES[room.row]);
  function introText(room) {
    if (room.kind === 'surprise') return 'Mỗi ký hiệu được gán một số, chớp qua hai lượt. Số nào điền sai thì phải nhớ tới lúc ra.';
    if (room.cubic) return `Đồ thị của một hàm số bậc ba và câu hỏi hiện ra cùng lúc. Đồ thị biến mất sau ${GRAPH_SEC} giây, câu hỏi ở lại.`;
    return [
      'Một phép tính, bốn đáp án.',
      'Một dãy chữ số hiện lên rồi biến mất. Được chọn 2 lần.',
      'Một dãy chữ số hiện lên rồi biến mất. Được chọn 2 lần.',
      'Vài hàm số và một giá trị x₀, hiện trong 15 giây.',
      'Vài hàm số và một giá trị x₀, hiện trong 15 giây.',
      'Ba phép nhân, hiện trong 12 giây.',
      'Bốn tích phân, hiện trong 16 giây.',
    ][room.row];
  }

  // ── question generators: each returns { view, viewSec, prompt, options[{html, correct, item}], attempts, wrongItems } ──
  function genArith() {
    const op = pick(['+', '−', '×', '÷']);
    let a, b, res;
    if (op === '+') { a = ri(12, 89) * 5; b = ri(12, 89) * 5; res = a + b; }
    else if (op === '−') { a = ri(40, 199) * 5; b = ri(5, a / 5 - 4) * 5; res = a - b; }
    else if (op === '×') { a = ri(12, 49); b = pick([4, 5, 6, 8, 12, 15, 20, 25]); res = a * b; }
    else { b = pick([3, 4, 5, 6, 7, 8, 9, 12, 15]); res = ri(12, 60); a = res * b; }
    const near = new Set([res]);
    const deltas = shuffle([1, 2, 5, 10, -1, -2, -5, -10, 3, -3, 20, -20]);
    for (const d of deltas) { if (near.size >= 4) break; if (res + d > 0) near.add(res + d); }
    const nums = shuffle([...near]);
    return {
      view: null, viewSec: 0,
      prompt: `<div class="expr">${a} ${op} ${b} = ?</div>`,
      options: nums.map((n) => ({ html: grp(n), correct: n === res, item: String(n) })),
      attempts: 1, wrongItems: nums.map(String),
    };
  }

  function genDigits(row) {
    const len = row === 1 ? ri(7, 10) : ri(10, 13);
    let s = String(ri(1, 9)); while (s.length < len) s += ri(0, 9);
    const kind = pick(['last', 'second', 'pos', 'pos']);
    let pos, ask;
    if (kind === 'last') { pos = len - 1; ask = 'Chữ số <b>cuối cùng</b> là chữ số nào?'; }
    else if (kind === 'second') { pos = len - 2; ask = 'Chữ số <b>gần cuối</b> là chữ số nào?'; }
    else { pos = ri(1, len - 3); ask = `Chữ số ở vị trí <b>thứ ${pos + 1}</b> (tính từ trái) là chữ số nào?`; }
    const right = s[pos];
    const set = new Set([right]); while (set.size < 4) set.add(String(ri(0, 9)));
    const opts = shuffle([...set]);
    return {
      view: `<div class="bigNum">${s}</div>`, viewSec: len <= 10 ? 8 : 9,
      prompt: `<p class="prompt">Dãy có ${len} chữ số. ${ask}</p>`,
      options: opts.map((d) => ({ html: d, correct: d === right, item: d })),
      attempts: 2, wrongItems: [s.slice(-4)],
    };
  }

  function polyTex(terms) { // terms: [[coef, 'x^2'], ...]
    let out = '';
    for (const [c, v] of terms) {
      if (c === 0) continue;
      const abs = Math.abs(c), sign = c < 0 ? '-' : '+';
      const body = v ? (abs === 1 ? v : abs + v) : String(abs);
      out += out ? ` ${sign} ${body}` : (c < 0 ? '-' : '') + body;
    }
    return out || '0';
  }
  function genFunction(x0) {
    const t = pick(['quad', 'cubic', 'abs', 'exp', 'prod', 'square']);
    const nz = (a, b) => { let v = 0; while (v === 0) v = ri(a, b); return v; };
    if (t === 'quad') { const a = nz(-3, 3), b = ri(-6, 6), c = ri(-9, 9); return { tex: polyTex([[a, 'x^2'], [b, 'x'], [c, '']]), f: (x) => a * x * x + b * x + c }; }
    if (t === 'cubic') { const a = nz(-2, 2), b = ri(-5, 5), c = ri(-9, 9); return { tex: polyTex([[a, 'x^3'], [b, 'x'], [c, '']]), f: (x) => a * x ** 3 + b * x + c }; }
    if (t === 'abs') { const a = nz(-4, 4), p = ri(-5, 5), c = ri(-9, 9); const inner = polyTex([[1, 'x'], [-p, '']]); const lead = a === 1 ? '' : a === -1 ? '-' : a; return { tex: `${lead}\\left|${inner}\\right|${c ? (c > 0 ? ' + ' + c : ' - ' + -c) : ''}`, f: (x) => a * Math.abs(x - p) + c }; }
    if (t === 'exp') { const k = ri(0 - x0, 6 - x0), c = ri(-12, 12); const ex = polyTex([[1, 'x'], [k, '']]); return { tex: `2^{${ex}}${c ? (c > 0 ? ' + ' + c : ' - ' + -c) : ''}`, f: (x) => 2 ** (x + k) + c }; }
    if (t === 'prod') { const p = ri(-6, 6), q = ri(-6, 6); return { tex: `(${polyTex([[1, 'x'], [p, '']])})(${polyTex([[1, 'x'], [-q, '']])})`, f: (x) => (x + p) * (x - q) }; }
    const a = nz(-3, 3), p = ri(-4, 4), c = ri(-9, 9);
    return { tex: `${a === 1 ? '' : a === -1 ? '-' : a}(${polyTex([[1, 'x'], [-p, '']])})^2${c ? (c > 0 ? ' + ' + c : ' - ' + -c) : ''}`, f: (x) => a * (x - p) ** 2 + c };
  }
  function genFunctions(row) {
    const n = row === 3 ? 3 : ri(4, 5);
    const names = ['f', 'g', 'h', 'k', 'm'];
    for (;;) {
      const x0 = row === 3 ? ri(-3, 4) : ri(-4, 5);
      const fs = Array.from({ length: n }, () => genFunction(x0));
      const vals = fs.map((f) => f.f(x0));
      if (new Set(vals).size !== n || vals.some((v) => !Number.isInteger(v) || Math.abs(v) > 999)) continue;
      const wantMax = R() < 0.5;
      const target = wantMax ? Math.max(...vals) : Math.min(...vals);
      return {
        view: `<div><div class="fnList">${fs.map((f, i) => `<div>${tex(names[i] + '(x) = ' + f.tex)}</div>`).join('')}</div><div class="x0">${tex('x_0 = ' + x0)}</div></div>`,
        viewSec: 15,
        prompt: `<p class="prompt">Tại x₀, hàm nào có giá trị <b>${wantMax ? 'lớn nhất' : 'nhỏ nhất'}</b>?</p>`,
        options: fs.map((f, i) => ({ html: tex(names[i] + '(x_0)'), correct: vals[i] === target, item: String(vals[i]) })),
        attempts: 1, wrongItems: vals.map(String),
      };
    }
  }

  function genProducts() {
    for (;;) {
      const ps = Array.from({ length: 3 }, () => {
        const la = ri(4, 7), lb = ri(4, 7);
        const x = ri(10 ** (la - 1), 10 ** la - 1), y = ri(10 ** (lb - 1), 10 ** lb - 1);
        return { x, y, tail: ((x % 10000) * (y % 10000)) % 10000 };
      });
      const tails = ps.map((p) => p.tail);
      if (new Set(tails).size !== 3) continue;
      const wantMax = R() < 0.5;
      const target = wantMax ? Math.max(...tails) : Math.min(...tails);
      const t4 = (n) => String(n).padStart(4, '0');
      return {
        view: `<div class="mulList">${ps.map((p, i) => `<div><span class="tag">(${i + 1})</span>${grp(p.x)} × ${grp(p.y)}</div>`).join('')}</div>`,
        viewSec: 12,
        prompt: `<p class="prompt">Lấy 4 chữ số cuối của mỗi tích. Tích nào cho số <b>${wantMax ? 'lớn nhất' : 'nhỏ nhất'}</b>?</p>`,
        options: ps.map((p, i) => ({ html: `Tích (${i + 1})`, correct: p.tail === target, item: t4(p.tail) })),
        attempts: 1, wrongItems: tails.map(t4),
      };
    }
  }

  // Integrands with no elementary antiderivative (or a very long one). Bounds keep values easy to estimate.
  const INTEGRANDS = [
    { tex: 'e^{-x^2}', f: (x) => Math.exp(-x * x), b: [[0, 1], [0, 2], [0, 3], [1, 2]] },
    { tex: '\\frac{\\sin x}{x}', f: (x) => Math.sin(x) / x, b: [[1, 2], [1, 3], [2, 3]] },
    { tex: '\\sqrt{1+x^3}', f: (x) => Math.sqrt(1 + x ** 3), b: [[0, 1], [0, 2], [1, 2], [1, 3]] },
    { tex: '\\sqrt{1+x^4}', f: (x) => Math.sqrt(1 + x ** 4), b: [[0, 1], [0, 2], [1, 2]] },
    { tex: '\\frac{1}{\\ln x}', f: (x) => 1 / Math.log(x), b: [[2, 3], [2, 4], [3, 5], [2, 6]] },
    { tex: 'x^{x}', f: (x) => x ** x, b: [[1, 2], [0.5, 1.5], [1, 2.5]] },
    { tex: '\\cos(x^2)', f: (x) => Math.cos(x * x), b: [[0, 1]] },
    { tex: 'e^{x^2}', f: (x) => Math.exp(x * x), b: [[0, 1], [1, 1.5]] },
    { tex: '\\frac{1}{1+x^4}', f: (x) => 1 / (1 + x ** 4), b: [[0, 1], [0, 2], [1, 3]] },
    { tex: '\\ln(1+x^3)', f: (x) => Math.log(1 + x ** 3), b: [[1, 2], [1, 3], [0, 2]] },
    { tex: 'e^{-x}\\sqrt{x}', f: (x) => Math.exp(-x) * Math.sqrt(x), b: [[1, 3], [0.5, 2]] },
  ];
  function simpson(f, a, b, n = 2000) {
    const h = (b - a) / n; let s = f(a) + f(b);
    for (let i = 1; i < n; i++) s += f(a + i * h) * (i % 2 ? 4 : 2);
    return (s * h) / 3;
  }
  function roundNice(x, up) { // round to 2 significant digits, outward
    const p = 10 ** Math.max(0, Math.floor(Math.log10(Math.abs(x))) - 1);
    return (up ? Math.ceil(x / p) : Math.floor(x / p)) * p;
  }
  function genIntegrals() {
    for (;;) {
      const T = 10 ** (2.3 + R() * 3.2); // 200 .. 300 000
      const chosen = shuffle(INTEGRANDS).slice(0, 4);
      const items = chosen.map((g) => {
        const [a, b] = pick(g.b);
        const I = simpson(g.f, a, b);
        const k = Math.max(2, Math.round((T * (0.55 + R() * 1.1)) / I));
        return { tex: `\\int_{${a}}^{${b}} ${k}\\,${g.tex}\\,dx`, v: Math.round(k * I) };
      });
      const vs = items.map((it) => it.v);
      if (vs.some((v) => v < 100 || v > 999999) || new Set(vs).size < 4) continue;
      const order = [...vs].sort((p, q) => p - q);
      const ci = ri(0, 3), v = vs[ci], oi = order.indexOf(v);
      const lo = oi > 0 ? order[oi - 1] : null, hi = oi < 3 ? order[oi + 1] : null;
      // the nearest neighbours must be at least 6% away, or estimating is hopeless
      if ((lo !== null && (v - lo) / v < 0.06) || (hi !== null && (hi - v) / v < 0.06)) continue;
      const gapLo = lo === null ? v * 0.3 : v - lo, gapHi = hi === null ? v * 0.3 : hi - v;
      let a = roundNice(v - gapLo * (0.3 + R() * 0.35), false);
      let b = roundNice(v + gapHi * (0.3 + R() * 0.35), true);
      if (!(a < v && v < b) || (lo !== null && a <= lo) || (hi !== null && b >= hi)) { a = Math.floor(v - gapLo / 2); b = Math.ceil(v + gapHi / 2); }
      if ((lo !== null && a <= lo) || (hi !== null && b >= hi)) continue;
      return {
        view: `<div class="intList">${items.map((it, i) => `<div><span class="tag">${LETTERS[i]}</span>${tex(it.tex)}</div>`).join('')}</div>`,
        viewSec: 16,
        prompt: `<p class="prompt">Tích phân nào có giá trị (làm tròn tới số nguyên) nằm trong <b>${tex('[' + grp(a).replace(/\u202f/g, '\\,') + ';\\ ' + grp(b).replace(/\u202f/g, '\\,') + ']')}</b>?</p>`,
        options: items.map((it, i) => ({ html: `Tích phân ${LETTERS[i]}`, correct: i === ci, item: String(it.v) })),
        attempts: 1, wrongItems: vs.map(String),
      };
    }
  }

  function genFor(row) {
    if (row === 0) return genArith();
    if (row <= 2) return genDigits(row);
    if (row <= 4) return genFunctions(row);
    if (row === 5) return genProducts();
    return genIntegrals();
  }

  // ── the rare cubic: a graph with two labelled extrema, which pin the function down, and one nasty question ──
  // Polynomials are BigInt arrays, lowest degree first, so root counts are exact (Sturm), never eyeballed.
  const pTrim = (a) => { while (a.length && a[a.length - 1] === 0n) a.pop(); return a; };
  const pAdd = (a, b) => pTrim(Array.from({ length: Math.max(a.length, b.length) }, (_, i) => (a[i] || 0n) + (b[i] || 0n)));
  const pMul = (a, b) => { const o = Array(Math.max(0, a.length + b.length - 1)).fill(0n); a.forEach((x, i) => b.forEach((y, j) => { o[i + j] += x * y; })); return pTrim(o); };
  const pDer = (a) => a.slice(1).map((c, i) => c * BigInt(i + 1));
  const bAbs = (x) => (x < 0n ? -x : x);
  function pRem(a, b) { // remainder up to a positive factor, content removed
    let r = a.slice(); const lb = b[b.length - 1], m = bAbs(lb);
    while (r.length >= b.length) {
      const k = r.length - b.length, c = lb < 0n ? -r[r.length - 1] : r[r.length - 1];
      r = r.map((x, i) => x * m - (i >= k ? c * b[i - k] : 0n)); pTrim(r);
    }
    const g = r.reduce((x, y) => { x = bAbs(x); y = bAbs(y); while (y) [x, y] = [y, x % y]; return x; }, 0n);
    return g > 1n ? r.map((x) => x / g) : r;
  }
  function realRoots(p) { // { n: number of distinct real roots, simple: no repeated root }
    const seq = [p, pDer(p)];
    for (;;) { const r = pRem(seq[seq.length - 2], seq[seq.length - 1]); if (!r.length) break; seq.push(r.map((x) => -x)); }
    const flips = (neg) => { let n = 0, last = 0; seq.forEach((q) => { let s = q[q.length - 1] > 0n ? 1 : -1; if (neg && q.length % 2 === 0) s = -s; if (last && s !== last) n++; last = s; }); return n; };
    return { n: flips(true) - flips(false), simple: seq[seq.length - 1].length === 1 };
  }
  // F(inner) where f = F / 4 and inner = P / q; the result is multiplied by q^3
  function compose(F, P, q) {
    let out = [], pw = [1n];
    F.forEach((c, i) => { out = pAdd(out, pMul([c * BigInt(q) ** BigInt(3 - i)], pw)); pw = pMul(pw, P); });
    return out;
  }

  function makeCubic() { // k[(x-m)^3 - 3d^2(x-m)] + c: extrema at m-d and m+d, all four coordinates whole numbers
    const [d, k4] = pick([[1, 2], [1, 4], [1, 6], [1, 8], [2, 1]]);
    const k = (pick([-1, 1]) * k4) / 4, m = ri(-2, 2), c = ri(-3, 3);
    const f = (x) => k * ((x - m) ** 3 - 3 * d * d * (x - m)) + c;
    const F = [-k * m ** 3 + 3 * d * d * k * m + c, 3 * k * m * m - 3 * d * d * k, -3 * k * m, k].map((v) => BigInt(Math.round(4 * v)));
    return { f, F, d, m, lo: Math.min(f(m - d), f(m + d)), hi: Math.max(f(m - d), f(m + d)) };
  }

  function graphSvg({ f, d, m, lo, hi }) {
    const W = 360, H = 240;
    const x0 = Math.min(m - 2.3 * d, -1), x1 = Math.max(m + 2.3 * d, 1);
    const pad = Math.max(1.4, (hi - lo) * 0.35), y0 = Math.min(lo - pad, -1), y1 = Math.max(hi + pad, 1);
    const X = (x) => ((x - x0) / (x1 - x0)) * W, Y = (y) => H - ((y - y0) / (y1 - y0)) * H;
    const n1 = (v) => v.toFixed(1), num = (v) => String(v).replace('-', '−');
    let grid = '';
    for (let x = Math.ceil(x0); x <= x1; x++) grid += `M${n1(X(x))} 0V${H}`;
    for (let y = Math.ceil(y0); y <= y1; y++) grid += `M0 ${n1(Y(y))}H${W}`;
    const pts = Array.from({ length: 181 }, (_, i) => { const x = x0 + ((x1 - x0) * i) / 180; return n1(X(x)) + ' ' + n1(Y(f(x))); });
    const ext = [m - d, m + d].map((x) => ({ x, y: f(x), top: f(x) === hi }));
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Đồ thị hàm số bậc ba, ${ext.map((e) => `${e.top ? 'cực đại' : 'cực tiểu'} (${num(e.x)}; ${num(e.y)})`).join(', ')}">
      <path class="gGrid" d="${grid}"/><path class="gAxis" d="M0 ${n1(Y(0))}H${W}M${n1(X(0))} 0V${H}"/>
      <text x="${W - 6}" y="${n1(Y(0) - 7)}" text-anchor="end">x</text><text x="${n1(X(0) + 7)}" y="13">y</text>
      <path class="gCurve" d="M${pts.join('L')}"/>
      ${ext.map((e) => `<circle cx="${n1(X(e.x))}" cy="${n1(Y(e.y))}" r="5"/><text class="gPt" x="${n1(X(e.x))}" y="${n1(Y(e.y) + (e.top ? -13 : 25))}" text-anchor="middle">(${num(e.x)}; ${num(e.y)})</text>`).join('')}</svg>`;
  }

  // Each returns null when the draw is unusable, else { type, ask, right, wrong, ...what a checker needs }
  const signed = (v) => (v < 0 ? ' - ' + -v : ' + ' + v);
  // which (x; m) gives f(x) / [f(x^2 - N) + m]^2 the property ok; the options are x and -x crossed with a good m and a bad one
  function pairAsk(f, ok, what) {
    const xs = [], Ds = []; for (let D = -12; D <= 12; D++) if (D) Ds.push(D);
    const works = (x, D) => ok(f(x) / (D * D));
    for (let x = 5; x <= 60; x++) [x, -x].forEach((v) => { if (Ds.some((D) => Math.abs(D) > 1 && works(v, D))) xs.push(v); });
    if (!xs.length) return null;
    const x = pick(xs), u = ri(-3, 4), N = x * x - u, fu = f(u);
    const good = Ds.filter((D) => Math.abs(D) > 1 && works(x, D)), bad = Ds.filter((D) => !works(x, D));
    if (!Number.isInteger(fu) || !bad.length) return null;
    const D = pick(good), E = pick(bad), m1 = D - fu, m2 = E - fu;
    if (works(-x, D) || works(-x, E) || new Set([x, -x, m1, m2]).size < 4) return null;
    const opt = (p, q) => ({ html: tex(`(${p};\\ ${q})`), item: [String(p), String(q)] });
    return { x, N, m1, m2, ask: `Cặp số nguyên ${tex('(x;\\ m)')} nào làm cho ${tex(`\\dfrac{f(x)}{\\left[f(x^2 - ${N}) + m\\right]^2}`)} ${what}?`, right: opt(x, m1), wrong: [opt(x, m2), opt(-x, m1), opt(-x, m2)] };
  }
  function expIntegral({ f }) {
    const a = ri(-3, 1), b = a + ri(1, 3), sq = simpson((x) => f(x) ** 2, a, b), ex = simpson((x) => Math.exp(f(x)), a, b), v = sq + ex, right = Math.round(v);
    // both terms must matter, and the rounding must not hang on the last digits
    if (right < 20 || right > 99999 || Math.min(sq, ex) < 0.05 * v || Math.abs(Math.abs(v - right) - 0.5) < 0.02) return null;
    const wrong = [sq, ex, ...shuffle([0.6, 0.8, 1.25, 1.5]).map((t) => v * t)].map(Math.round).filter((w) => Math.abs(w - right) >= 0.05 * right);
    return { a, b, ask: `Tính ${tex(`\\int_{${a}}^{${b}} \\left[e^{f(x)} + f(x)^2\\right]dx`)}, làm tròn tới số nguyên.`, right, wrong };
  }
  const CUBIC_ASKS = [
    function integralOfSquare({ f }) {
      const a = ri(-3, 1), b = a + ri(1, 3), v = simpson((x) => f(x) ** 2, a, b), right = Math.round(v);
      if (right < 5 || right > 99999 || Math.abs(Math.abs(v - right) - 0.5) < 0.02) return null;
      const wrong = shuffle([0.5, 0.7, 0.85, 1.2, 1.4, 1.8]).map((t) => Math.round(right * t));
      return { a, b, ask: `Tính ${tex(`\\int_{${a}}^{${b}} f(x)^2\\,dx`)}, làm tròn tới số nguyên.`, right, wrong };
    },
    function perfectSquare({ f }) {
      const isSq = (v) => v >= 0 && Number.isInteger(v) && Number.isInteger(Math.sqrt(v));
      return pairAsk(f, isSq, 'là một số chính phương');
    },
    function primeValue({ f }) {
      const isPrime = (v) => { if (!Number.isInteger(v) || v < 2) return false; for (let i = 2; i * i <= v; i++) if (v % i === 0) return false; return true; };
      return pairAsk(f, isPrime, 'là một số nguyên tố');
    },
    function mixedEquation({ F }) { // f(x)/x^2 + f(f(x)) = c, times 256 x^2; x = 0 is not allowed
      const c = ri(-3, 6), ff = compose(F, F, 4);
      const g = pAdd(pMul([64n], F), pMul([0n, 0n, 1n], pAdd(ff, [BigInt(-256 * c)])));
      return { c, ask: `Phương trình ${tex(`\\dfrac{f(x)}{x^2} + f(f(x)) = ${c}`)} có bao nhiêu nghiệm thực?`, right: realRoots(g).n - (g[0] === 0n ? 1 : 0), count: 11 };
    },
    function doubleF({ F }) {
      const c = ri(-4, 4);
      return { c, ask: `Phương trình ${tex(`f(f(x)) = ${c}`)} có bao nhiêu nghiệm thực phân biệt?`, right: realRoots(pAdd(compose(F, F, 4), [BigInt(-256 * c)])).n, count: 9 };
    },
    function countM({ F, f, lo, hi }) {
      const b = pick([-4, -2, 2, 4]), e = ri(-3, 3), base = compose(F, [BigInt(e), BigInt(b), 1n], 1), by = {};
      const v = f(e - (b * b) / 4); // past these three values there are at most 2 roots, so the range below covers every m
      for (let m = Math.floor(Math.min(lo, v)) - 1; m <= Math.max(hi, v) + 1; m++) { const { n } = realRoots(pAdd(base, [BigInt(-4 * m)])); if (n > 2) by[n] = (by[n] || 0) + 1; }
      if (!Object.keys(by).length) return null;
      const n = Number(pick(Object.keys(by)));
      return { b, e, n, ask: `Có bao nhiêu số nguyên ${tex('m')} để phương trình ${tex(`f(x^2${signed(b).replace(/(\d+)$/, '$1x')}${e ? signed(e) : ''}) = m`)} có đúng ${n} nghiệm thực phân biệt?`, right: by[n], count: 99 };
    },
    function extremaOfDouble({ F }) {
      const r = realRoots(pDer(compose(F, F, 4)));
      return r.simple ? { ask: `Hàm số ${tex('g(x) = f(f(x))')} có bao nhiêu điểm cực trị?`, right: r.n, wrong: shuffle([0, 2, 4, 6, 8]) } : null; // always even: an odd option would give itself away
    },
    function maxOfDouble({ f, d, m }) {
      const a = ri(-3, 1), b = a + ri(1, 3), crit = [m - d, m + d];
      const ts = [a, b, ...crit.filter((x) => x > a && x < b)].map(f), t0 = Math.min(...ts), t1 = Math.max(...ts);
      const right = Math.max(...[t0, t1, ...crit.filter((t) => t > t0 && t < t1)].map(f));
      if (!Number.isInteger(right) || Math.abs(right) > 99999) return null;
      return { a, b, ask: `Tìm giá trị lớn nhất của ${tex('f(f(x))')} trên đoạn ${tex(`[${a};\\ ${b}]`)}.`, right, wrong: shuffle([f(a), f(b), f(f(a)), f(f(b)), f(t0), f(t1), right + 2, right - 2, right + 4].filter(Number.isInteger)) };
    },
  ];
  function genCubic(type) { // 'exp', an index into CUBIC_ASKS (tests), or anything else for a random one
    const make = type === 'exp' ? expIntegral : CUBIC_ASKS[type] || pick(CUBIC_ASKS);
    for (;;) {
      const cubic = makeCubic(), q = make(cubic);
      if (!q) continue;
      const plain = (v) => ({ html: tex(grp(v).replace(/\u202f/g, '\\,')), item: String(v) });
      const wrong = q.wrong || shuffle([-4, -3, -2, -1, 1, 2, 3, 4].map((t) => q.right + t).filter((v) => v >= 0 && v <= q.count));
      const seen = new Set([q.right]), three = [];
      for (const v of wrong) if (three.length < 3 && !seen.has(v)) { seen.add(v); three.push(v); }
      if (three.length < 3) continue;
      const all = [q.right, ...three].map((v, i) => ({ ...(typeof v === 'object' ? v : plain(v)), correct: i === 0 }));
      return {
        view: null, viewSec: 0, graph: graphSvg(cubic),
        prompt: `<p class="prompt">${q.ask}</p>`,
        options: shuffle(all), attempts: 1, wrongItems: [...new Set(all.flatMap((o) => o.item))],
        meta: { ...q, type: make.name, F: cubic.F.map(Number) },
      };
    }
  }

  // ── running a question ──
  function runQuestion(rid) {
    const room = G.rooms[rid];
    const q = room.cubic ? genCubic(room.cubic) : genFor(room.row);
    const value = room.kind === 'jackpot' ? JACKPOT : room.value;
    stage.innerHTML = `<div class="card">
      <div class="qHead"><h2>${kindName(room)}</h2><span class="clock" id="clock">${Q_TIME}</span></div>
      <div class="timer" id="timer"><i></i></div>
      <div class="view" id="view"></div>
      ${q.graph ? `<div class="graph" id="graph">${q.graph}</div>` : ''}
      <div id="ask" hidden></div>
      <p class="feedback" id="fb" role="status"></p></div>`;
    const view = $('#view'), ask = $('#ask'), bar = $('#timer i'), clock = $('#clock');
    const t0 = performance.now();
    let attemptsLeft = q.attempts, over = false;
    if (q.view) view.innerHTML = q.view; else view.hidden = true;

    const tick = every(() => {
      const left = Math.max(0, Q_TIME - (performance.now() - t0) / 1000);
      bar.style.transform = `scaleX(${left / Q_TIME})`;
      clock.textContent = Math.ceil(left);
      $('#timer').classList.toggle('low', left < 8); clock.classList.toggle('low', left < 8);
      if (left <= 0 && !over) finish(false, null);
    }, 100);

    const showAsk = () => {
      view.hidden = true;
      ask.hidden = false;
      ask.innerHTML = q.prompt + `<div class="opts">${q.options.map((o, i) => `<button class="opt" data-i="${i}">${o.html}</button>`).join('')}</div>`;
      ask.querySelectorAll('.opt').forEach((b) => (b.onclick = () => choose(Number(b.dataset.i), b)));
    };
    if (q.viewSec) later(showAsk, q.viewSec * 1000); else showAsk();
    // the box keeps its size, so the options do not jump under the pointer
    if (q.graph) { const g = $('#graph'); later(() => { g.innerHTML = '<p>Đồ thị đã biến mất.</p>'; }, GRAPH_SEC * 1000); }

    function choose(i, btn) {
      if (over) return;
      if (q.options[i].correct) { btn.classList.add('right'); return finish(true, i); }
      btn.classList.add('wrong'); btn.disabled = true; attemptsLeft--;
      if (attemptsLeft > 0) { sfx.bad(); $('#fb').className = 'feedback bad'; $('#fb').textContent = 'Sai. Còn 1 lần chọn.'; return; }
      finish(false, i);
    }
    function finish(ok, i) {
      over = true; clearInterval(tick); timers.delete(tick);
      ask.querySelectorAll('.opt').forEach((b) => (b.disabled = true));
      const fb = $('#fb');
      if (ok) {
        sfx.good(); G.money += value;
        fb.className = 'feedback good'; fb.textContent = 'Đúng, thêm ' + fmt(value) + ' vào vali.';
        G.el[rid] = [].concat(q.options[i].item);
      } else {
        sfx.bad();
        fb.className = 'feedback bad'; fb.textContent = i === null ? 'Hết giờ.' : 'Sai.';
        if (!ask.hidden) ask.querySelectorAll('.opt').forEach((b, j) => q.options[j].correct && b.classList.add('right'));
        G.el[rid] = q.wrongItems.slice();
      }
      drawMaze();
      later(() => afterRoom(ok), 1500);
    }
  }

  // ── Surprise Room ──
  const SYMBOLS = ['∑', '∫', 'π', '∞', '√', '∂', '∇', '∀', '∃', '≈', 'θ', 'λ', 'Ω', 'φ', '∮', '⊕'];
  function runSurprise(rid) {
    const n = ri(4, 5);
    const syms = shuffle(SYMBOLS).slice(0, n);
    const nums = []; while (nums.length < n) { const v = ri(1, 300); if (!nums.includes(v)) nums.push(v); }
    stage.innerHTML = `<div class="card">
      <div class="qHead"><h2>Surprise Room</h2><span class="clock" id="clock"></span></div>
      <p class="prompt" id="sPrompt">Nhớ số gán cho từng ký hiệu. Mỗi số chớp ${String(FLASH_MS / 1000).replace('.', ',')} giây, hai lượt.</p>
      <div class="symRow" id="syms">${syms.map((s) => `<div class="sym"><span>${s}</span><span class="n"></span></div>`).join('')}</div>
      <div class="row-actions" id="sAct" hidden><button class="btn primary" id="sDone">Xong</button></div>
      <p class="feedback" id="fb" role="status"></p></div>`;
    const cells = [...stage.querySelectorAll('.sym')];
    let step = 0;
    const seq = [...Array(n).keys(), ...Array(n).keys()];
    const flashNext = () => {
      cells.forEach((c) => { c.classList.remove('flash'); c.querySelector('.n').textContent = ''; });
      if (step >= seq.length) return later(askBack, 350);
      const i = seq[step++];
      later(() => { cells[i].classList.add('flash'); cells[i].querySelector('.n').textContent = nums[i]; sfx.flash(); later(flashNext, FLASH_MS); }, 120);
    };
    later(flashNext, 900);

    function askBack() {
      $('#sPrompt').textContent = 'Điền lại số của từng ký hiệu.';
      cells.forEach((c, i) => { c.querySelector('.n').outerHTML = `<input inputmode="numeric" maxlength="3" autocomplete="off" aria-label="Số của ${syms[i]}">`; });
      $('#sAct').hidden = false;
      const inputs = stage.querySelectorAll('.sym input');
      inputs[0].focus();
      inputs.forEach((inp, i) => inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { if (i < inputs.length - 1) inputs[i + 1].focus(); else done(); } }));
      const t0 = performance.now(), clock = $('#clock');
      const tick = every(() => {
        const left = Math.max(0, SURPRISE_INPUT - (performance.now() - t0) / 1000);
        clock.textContent = Math.ceil(left);
        if (left <= 0) done();
      }, 100);
      let over = false;
      $('#sDone').onclick = done;
      function done() {
        if (over) return; over = true; clearInterval(tick); timers.delete(tick);
        const missed = [];
        inputs.forEach((inp, i) => { inp.disabled = true; const ok = Number(inp.value) === nums[i] && inp.value.trim() !== ''; cells[i].classList.add(ok ? 'right' : 'wrong'); if (!ok) missed.push(String(nums[i])); });
        $('#sDone').disabled = true;
        const fb = $('#fb');
        if (missed.length) { sfx.bad(); fb.className = 'feedback bad'; fb.textContent = `Sai ${missed.length}/${n}. Những số đó phải nhớ khi ra.`; G.el[rid] = missed; }
        else { sfx.good(); fb.className = 'feedback good'; fb.textContent = 'Đúng hết. Phòng này không thêm số nào.'; G.el[rid] = []; }
        later(() => afterRoom(missed.length === 0), 1700);
      }
    }
  }

  // ── after each room: doors ──
  // A wrong answer shuts either the room straight ahead or the two next door, and returns the line that says so.
  function shutRooms() {
    const c = G.rooms[G.cur].col, free = (rid) => !G.path.includes(rid) && !G.closed.includes(rid);
    const ahead = G.row + 1 < ROWS.length ? [id(G.row + 1, c + (ROWS[G.row + 1] - ROWS[G.row]) / 2)].filter(free) : [];
    const left = c > 0 && free(id(G.row, c - 1)), right = c + 1 < ROWS[G.row] && free(id(G.row, c + 1));
    const sides = [left && id(G.row, c - 1), right && id(G.row, c + 1)].filter(Boolean);
    if (!ahead.length && !sides.length) return '';
    if (ahead.length && (!sides.length || R() < 0.5)) { G.closed.push(...ahead); return 'Phòng ngay phía trên đã bị chặn.'; }
    G.closed.push(...sides);
    return left && right ? 'Hai phòng bên trái và bên phải đã bị chặn.' : `Phòng bên ${left ? 'trái' : 'phải'} đã bị chặn.`;
  }

  function afterRoom(ok) {
    setPhase('maze');
    const msg = !ok && G.row > 0 ? shutRooms() : '';
    drawMaze();
    if (!moves().length) return stuck();
    note.textContent = msg;
    note.className = 'mazeNote' + (msg ? ' bad' : '');
    stage.innerHTML = `<div class="card"><h2>Đi tiếp hay thoát?</h2>
      <p class="lead">Đi tiếp: chọn một phòng tô màu. Thoát bây giờ: đi ngược ${G.path.length} phòng trong ${G.path.length * EXIT_PER_ROOM} giây.</p>
      <div class="row-actions"><button class="btn" id="exitBtn2">Thoát mê cung</button></div></div>`;
    $('#exitBtn2').onclick = startExit;
  }

  function stuck() {
    G.stuck = true;
    const lost = G.money / 2; G.money -= lost;
    drawMaze();
    note.textContent = ''; note.className = 'mazeNote';
    stage.innerHTML = `<div class="card"><h2>Bị kẹt, không còn phòng nào để đi</h2>
      <p class="lead">Bạn mất một nửa số tiền (${fmt(lost)}) và phải thoát ngay.</p>
      <button class="btn primary" id="goExit">Bắt đầu thoát</button></div>`;
    $('#goExit').onclick = startExit;
  }

  // ── leaving: the offer, then the walk back ──
  const elCount = () => Object.values(G.el).reduce((s, a) => s + a.length, 0);
  function startExit() {
    if (!G.path.length) return;
    clearAll();
    note.textContent = ''; note.className = 'mazeNote';
    if (G.money <= 0) return beginWalk();
    setPhase('offer');
    const factor = Math.max(0.1, 0.9 - 0.04 * elCount());
    G.offer = Math.max(500, Math.round((G.money * factor) / 500) * 500);
    drawMaze();
    stage.innerHTML = `<div class="card"><h2>Lời đề nghị</h2>
      <div class="offerAmt">${fmt(G.offer)}</div>
      <p class="lead">Nhận thì chắc chắn có số tiền này, dù ra được hay không. Từ chối thì ra được mới có ${fmt(G.money)} trong vali, không ra được là trắng tay.</p>
      <div class="row-actions"><button class="btn primary" id="take">Nhận</button><button class="btn" id="reject">Từ chối</button></div></div>`;
    $('#take').onclick = () => { G.offerTaken = true; beginWalk(); };
    $('#reject').onclick = () => { G.offerTaken = false; beginWalk(); };
  }

  function beginWalk() {
    const limit = G.path.length * EXIT_PER_ROOM;
    G.exit = { idx: G.path.length - 1, at: G.cur, stage: 'recall', done: [], end: performance.now() + limit * 1000, limit, over: false, half: false };
    setPhase('exit');
    note.textContent = 'Đèn đã tắt.'; note.className = 'mazeNote';
    drawMaze();
    stage.innerHTML = `<div class="card">
      <div class="qHead"><h2>Đường ra</h2><span class="exitTime"><span id="pen"></span><span class="exitClock" id="eClock"></span></span></div>
      <div class="timer" id="timer"><i></i></div>
      <div id="ePanel"></div>
      <div class="row-actions seqRow"><button class="btn ghost" id="seqBtn">Nhập cả dãy, nhận một nửa tiền</button></div></div>`;
    $('#seqBtn').onclick = openSequence;
    every(exitTick, 100);
    exitTick();
    recallPanel();
  }

  function exitTick() {
    const ex = G.exit; if (!ex || ex.over) return;
    const left = Math.max(0, (ex.end - performance.now()) / 1000);
    const el = $('#eClock'); if (!el) return;
    el.textContent = Math.floor(left / 60) + ':' + String(Math.floor(left % 60)).padStart(2, '0') + '.' + Math.floor((left * 10) % 10);
    el.classList.toggle('low', left < 10);
    $('#timer i').style.transform = `scaleX(${left / ex.limit})`;
    $('#timer').classList.toggle('low', left < 10);
    if (left <= 0) endWalk(false, 'Hết giờ.');
  }

  function parseNums(s) { return (s.match(/-?\d+/g) || []).map(Number); }
  function sameMultiset(a, b) {
    if (a.length !== b.length) return false;
    const x = [...a].sort((p, q) => p - q), y = [...b].sort((p, q) => p - q);
    return x.every((v, i) => v === y[i]);
  }

  function recallPanel() {
    const ex = G.exit, rid = G.path[ex.idx], need = G.el[rid] || [];
    ex.stage = 'recall'; ex.at = rid; drawMaze();
    const p = $('#ePanel');
    if (!need.length) {
      p.innerHTML = `<p class="prompt">Phòng ${roomName(rid)}: không có số nào để nhắc lại.</p>`;
      return later(() => toMove(), 900);
    }
    p.innerHTML = `<div class="field"><label for="rIn">Số của phòng bạn đang đứng</label>
      <input id="rIn" type="text" autocomplete="off" placeholder="42 hoặc 3 7 0 9">
      <small>Phòng có nhiều số thì nhập hết, cách nhau bằng dấu cách, thứ tự tùy ý. Sai bị trừ ${WRONG_RECALL} giây.</small></div>
      <div class="row-actions"><button class="btn primary" id="rOk">Xác nhận</button><p class="feedback" id="fb" role="status"></p></div>`;
    const inp = $('#rIn'); inp.focus();
    const submit = () => {
      if (ex.over) return;
      if (sameMultiset(parseNums(inp.value), need.map(Number))) { sfx.good(); ex.done.push(rid); return toMove(); }
      sfx.bad(); ex.end -= WRONG_RECALL * 1000;
      $('#fb').className = 'feedback bad'; $('#fb').textContent = 'Chưa đúng.';
      $('#pen').innerHTML = `<span class="penalty">−${WRONG_RECALL}s</span>`; later(() => { const pe = $('#pen'); if (pe) pe.innerHTML = ''; }, 900);
      inp.select();
    };
    $('#rOk').onclick = submit;
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }); // else the same Enter also clicks the room that takes focus
  }

  function toMove() {
    const ex = G.exit; if (ex.over) return;
    ex.stage = 'move'; drawMaze();
    $('#ePanel').innerHTML = `<p class="prompt">${ex.idx === 0 ? 'Bấm <b>Lối ra</b> bên dưới mê cung.' : 'Bấm vào phòng bạn đã đi qua <b>ngay trước</b> phòng này.'}</p><p class="feedback" id="fb" role="status"></p>`;
    const here = $('.room.current', mazeEl); if (here) here.focus({ preventScroll: true });
  }

  function exitPick(target, el) {
    const ex = G.exit; if (!ex || ex.over || ex.stage !== 'move') return;
    const right = ex.idx === 0 ? 'door' : G.path[ex.idx - 1];
    if (target === right) {
      if (target === 'door') return endWalk(true, '');
      ex.idx--; return recallPanel();
    }
    sfx.klaxon();
    el.classList.add('wrongPick'); later(() => el.classList.remove('wrongPick'), 450);
    const fb = $('#fb'); if (fb) { fb.className = 'feedback bad'; fb.textContent = 'Sai đường. Đồng hồ vẫn chạy.'; }
  }

  function openSequence() {
    const ex = G.exit; if (ex.over) return;
    $('#ePanel').innerHTML = `<div class="field"><label for="sIn">Toàn bộ dãy số</label>
      <textarea id="sIn" autocomplete="off" placeholder="Mọi số của mọi phòng, thứ tự tùy ý"></textarea>
      <small>Đúng hết thì ra ngay với một nửa số tiền. Sai một số là thua.</small></div>
      <div class="row-actions"><button class="btn danger" id="sOk">Nộp cả dãy</button><button class="btn ghost" id="sBack">Quay lại</button></div>`;
    $('#seqBtn').hidden = true;
    $('#sIn').focus();
    $('#sBack').onclick = () => { $('#seqBtn').hidden = false; ex.stage === 'move' ? toMove() : recallPanel(); };
    $('#sOk').onclick = () => {
      const all = Object.values(G.el).flat().map(Number);
      ex.half = true;
      if (sameMultiset(parseNums($('#sIn').value), all)) endWalk(true, 'Cả dãy đều đúng.');
      else endWalk(false, 'Dãy có số sai.');
    };
  }

  function endWalk(ok, why) {
    const ex = G.exit; if (ex.over) return;
    ex.over = true; clearAll();
    ok ? sfx.good() : sfx.bad();
    const earned = ok ? (ex.half ? G.money / 2 : G.money) : 0;
    const final = G.offerTaken ? G.offer : earned;
    setPhase('result');
    // light the whole route back up
    G.phase = 'maze'; G.cur = null; drawMaze(); G.phase = 'result';
    mazeEl.querySelectorAll('.room').forEach((b) => { b.disabled = true; b.classList.remove('open'); });
    $('#exitBtn').disabled = true;
    note.textContent = ''; note.className = 'mazeNote';
    const route = G.path.map((rid) => `<tr><th scope="row">${roomName(rid)}</th><td>${(G.el[rid] || []).map((x) => `<span>${x}</span>`).join(' ') || 'không có số'}</td></tr>`).join('');
    const sideNote = G.offerTaken
      ? `Bạn đã nhận lời đề nghị ${fmt(G.offer)}. Nếu từ chối, bạn ${ok ? 'đã nhận ' + fmt(earned) : 'đã trắng tay'}.`
      : (G.offer ? `Lời đề nghị bạn từ chối là ${fmt(G.offer)}.` : '');
    stage.innerHTML = `<div class="card result"><h1>${ok ? 'Bạn đã ra khỏi mê cung' : 'Bạn không ra được'}</h1>
      <div class="offerAmt">${fmt(final)}</div>
      <p class="lead">${esc(why)} ${sideNote}${G.stuck ? ' Bạn bị kẹt nên đã mất một nửa số tiền trước khi thoát.' : ''}${ex.half && ok ? ' Nhập cả dãy nên chỉ nhận một nửa.' : ''}</p>
      <div class="row-actions"><button class="btn primary" id="again">Chơi lại</button></div>
      <table class="route"><caption>${elCount()} số phải nhớ, theo thứ tự các phòng đã vào</caption><tbody>${route}</tbody></table></div>`;
    $('#again').onclick = () => start();
  }

  // ── start, fullscreen and the leave-the-tab rule ──
  let guarding = false;
  function showStart(notice) {
    clearAll(); G = null; guarding = false;
    setPhase('start');
    drawMaze();
    stage.innerHTML = '';
    stage.appendChild($('#tplStart').content.cloneNode(true));
    note.textContent = ''; note.className = 'mazeNote';
    if (notice) { const n = $('#abortNote'); n.hidden = false; n.textContent = notice; }
    $('#startBtn').onclick = start;
  }
  async function start() {
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen && !params.has('nofs')) {
      try { await el.requestFullscreen({ navigationUI: 'hide' }); } catch (e) { /* refused: play on, the tab rule still holds */ }
    }
    clearAll();
    newGame();
    guarding = true;
    setPhase('maze');
    drawMaze();
    stage.innerHTML = `<div class="card"><h2>Vào mê cung</h2>
      <p class="lead">Bấm phòng tô màu ở hàng dưới cùng. Từ giờ đừng rời tab này.</p></div>`;
  }
  function abort(reason) {
    if (!guarding || !G || G.phase === 'result') return;
    showStart(reason);
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) abort('Ván trước đã bị hủy vì bạn rời tab.'); });
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) abort('Ván trước đã bị hủy vì bạn thoát toàn màn hình.'); });
  $('#exitBtn').onclick = () => { if (G && G.phase === 'maze') startExit(); };

  // test hook
  window.XS = { get state() { return G; }, gen: genFor, genCubic, start, abort };

  showStart();
})();
