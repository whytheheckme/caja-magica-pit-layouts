// Pit auto-fitter. Works on grids over one connected part of the pit area:
//   pitOK   where a pit may stand: inside the area, clear of walls, columns, door and fire-equipment
//           clearances and other items' areas
//   walkOK  where people may walk: clear of walls and columns (clearances and other items' areas are walkable)
//   exitOK  (optional) where the area lets out: in front of a door, or an edge open to more floor
//
// Rules:
//   - Every pit is 3 x 3 m and faces an aisle at least `aisle` wide that no other pit stands in; beside a
//     column the aisle may narrow to `pinch`.
//   - Walls first: pits are lined up along the walls (backs to the wall, facing in), each with its aisle in
//     front. The rest of the area is then filled with rows, single or back to back.
//   - Cross aisles (`crossAisle` wide, default the aisle width) cut the rows every `crossEvery` pits. They sit
//     at the same places in every row, so they run straight through a stack of rows. Their positions are
//     tried at 3 m steps, then 1.5 m either side of the best. Pits with their back to a wall aren't cut:
//     there's nothing behind them to cross to.
//   - With exitOK: a pit is dropped if its aisle can't be followed, at least `pinch` wide all the way, to
//     a door or an open edge of the area.
// Several arrangements are tried (walls lined or not, rows east-west or north-south, the area whole or cut
// in two where its width changes sharply) and ranked on pits, plus `wallWeight` (default 0.5) for each pit
// with its back to a wall, so a layout that lines the walls and leaves the middle open wins over one with a
// pit or two more scattered through it. Each separate run of pits costs `groupCost` (default 0.5), so fewer,
// longer runs win over the same number of pits in scattered pairs. Pits standing alone (no pit beside them,
// no wall behind) don't count towards the rank, though they stay in the layout.
//
// fitLevel(job) builds these grids for one level of a draft from its shapes and the obstacle mask, grows
// clicked rooms out to their walls, fits each connected part, and also tries fitting each shape on its own
// where several touch. The same file runs as a web worker (one level per message).
//
//   CMFit.fit(pitOK, walkOK, W, H, cell, opts, exitOK)
//     -> { pits: [[x, y, w, h, face]] in metres from the grid origin, dir, count, dropped, checked, walls }
//   opts: pit (m, 3), aisle (m, 2.7), pinch (m, 2.5), crossEvery (pits, 0 = none), crossAisle (m),
//         wallWeight (0.5), groupCost (0.5), cuts (true), dir ("ew" or "ns" to try one row direction only),
//         debug (adds `info`)
//   face: the side the aisle is on, 0 north, 1 east, 2 south, 3 west
(function (root) {
  "use strict";

  function integral(free, W, H) {
    // S[y*(W+1)+x] = number of blocked (not free) cells above-left of (x, y)
    const S = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let run = 0;
      for (let x = 0; x < W; x++) {
        run += free[y * W + x] ? 0 : 1;
        S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + run;
      }
    }
    return S;
  }
  // blocked cells in a rectangle; cells outside the grid count as blocked
  function blockedIn(S, W, H, x, y, w, h) {
    const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(W, x + w), y1 = Math.min(H, y + h);
    if (x1 <= x0 || y1 <= y0) return w * h;
    const W1 = W + 1;
    return S[y1 * W1 + x1] - S[y0 * W1 + x1] - S[y1 * W1 + x0] + S[y0 * W1 + x0] + (w * h - (x1 - x0) * (y1 - y0));
  }
  function transpose(m, W, H) {
    const t = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) t[x * H + y] = m[y * W + x];
    return t;
  }
  // the aisle in front of a pit, the strip of cells right behind it, and its own back edge, by face
  const aisleOf = (f, x, y, P, Q) => (f === 2 ? [x, y + P, P, Q] : f === 0 ? [x, y - Q, P, Q] : f === 1 ? [x + P, y, Q, P] : [x - Q, y, Q, P]);
  const backOf = (f, x, y, P) => (f === 2 ? [x, y - 1, P, 1] : f === 0 ? [x, y + P, P, 1] : f === 1 ? [x - 1, y, 1, P] : [x + P, y, 1, P]);
  const edgeOf = (f, x, y, P) => (f === 2 ? [x, y, P, 1] : f === 0 ? [x, y + P - 1, P, 1] : f === 1 ? [x, y, 1, P] : [x + P - 1, y, 1, P]);
  const BACKED = 0.6;   // share of a pit's back that must be against a wall or the area's edge

  // Pits along the walls, facing in. faces: the order to line them (2 = north walls, pits facing south;
  // 0 = south walls; 1 = west walls; 3 = east walls). Each goes where a pit and its aisle fit, its back is
  // against a wall (not open floor at the edge of the area), and it doesn't stand in an earlier pit's aisle.
  // Where a wall pit could go for each face, in the order to try them (along the wall, nearest first).
  function wallSpots(W, H, P, Q, SP, SW, SX) {
    const W1 = W + 1, spots = {};
    for (const f of [0, 1, 2, 3]) {
      const list = [];
      for (let y = 0; y + P <= H; y++) {
        const r0 = y * W1, r1 = (y + P) * W1;
        for (let x = 0; x + P <= W; x++) {
          if (SP[r1 + x + P] - SP[r0 + x + P] - SP[r1 + x] + SP[r0 + x]) continue;   // pit cells all free
          const a = aisleOf(f, x, y, P, Q);
          if (blockedIn(SW, W, H, a[0], a[1], a[2], a[3])) continue;
          const b = backOf(f, x, y, P);
          if (blockedIn(SW, W, H, b[0], b[1], b[2], b[3]) < BACKED * P) continue;
          if (SX) {
            const e = edgeOf(f, x, y, P), exits = P - blockedIn(SX, W, H, e[0], e[1], e[2], e[3]);
            if (exits > 0.4 * P) continue;               // its back would be to open floor, not a wall
          }
          list.push([x, y]);
        }
      }
      const key = f === 2 ? ([x, y]) => y * W + x : f === 0 ? ([x, y]) => (H - y) * W + x
        : f === 1 ? ([x, y]) => x * H + y : ([x, y]) => (W - x) * H + y;
      spots[f] = list.sort((p, q) => key(p) - key(q));
    }
    return spots;
  }
  function frame(walkOK, W, H, P, A, Q, faces, spots) {
    const occ = new Uint8Array(W * H), pits = [];   // occ: 1 pit, 2 aisle kept clear for it
    for (const f of faces) {
      for (const [x, y] of spots[f]) {
        let ok = true;
        for (let j = y; j < y + P && ok; j++) for (let i = x; i < x + P; i++) if (occ[j * W + i]) { ok = false; break; }
        if (!ok) continue;
        const a = aisleOf(f, x, y, P, Q);
        for (let j = a[1]; j < a[1] + a[3] && ok; j++) for (let i = a[0]; i < a[0] + a[2]; i++) if (occ[j * W + i] === 1) { ok = false; break; }
        if (!ok) continue;
        for (let j = y; j < y + P; j++) occ.fill(1, j * W + x, j * W + x + P);
        const r = aisleOf(f, x, y, P, A);
        for (let j = Math.max(0, r[1]); j < Math.min(H, r[1] + r[3]); j++) for (let i = Math.max(0, r[0]); i < Math.min(W, r[0] + r[2]); i++) {
          const k = j * W + i;
          if (!occ[k] && walkOK[k]) occ[k] = 2;
        }
        pits.push([x, y, f, 1]);
      }
    }
    return { pits, occ };
  }

  // One row direction over (possibly walled-in) grids: rows run along x. ok/back rows are cached across
  // the cross-aisle offsets tried.
  function makeWay(pitOK, walkOK, W, H, tr) {
    const pk = tr ? transpose(pitOK, W, H) : pitOK, wk = tr ? transpose(walkOK, W, H) : walkOK;
    const w = tr ? H : W, h = tr ? W : H;
    return { tr, W: w, H: h, SP: integral(pk, w, h), SW: integral(wk, w, h), ok: new Map(), back: new Map() };
  }
  function okRow(way, y, up, P, Q) {
    const key = y * 2 + (up ? 1 : 0);
    let a = way.ok.get(key);
    if (a) return a;
    const { W, H, SP, SW } = way, ay = up ? y - Q : y + P;
    a = new Int32Array(W + 1).fill(W);                 // a[x] = the first x' >= x where a pit and its aisle fit
    if (y + P <= H && ay >= 0 && ay + Q <= H) {
      const W1 = W + 1, p0 = y * W1, p1 = (y + P) * W1, q0 = ay * W1, q1 = (ay + Q) * W1;
      for (let x = W - P; x >= 0; x--) {
        const free = SP[p1 + x + P] - SP[p0 + x + P] - SP[p1 + x] + SP[p0 + x] === 0
          && SW[q1 + x + P] - SW[q0 + x + P] - SW[q1 + x] + SW[q0 + x] === 0;
        a[x] = free ? x : a[x + 1];
      }
    }
    way.ok.set(key, a);
    return a;
  }
  function backRow(way, y, up, P) {
    const key = y * 2 + (up ? 1 : 0);
    let a = way.back.get(key);
    if (a) return a;
    const { W, H, SW } = way, by = up ? y + P : y - 1;
    a = new Uint8Array(W);
    if (by < 0 || by >= H) a.fill(1);
    else {
      const W1 = W + 1, b0 = by * W1, b1 = (by + 1) * W1;
      for (let x = 0; x + P <= W; x++) a[x] = SW[b1 + x + P] - SW[b0 + x + P] - SW[b1 + x] + SW[b0 + x] >= BACKED * P ? 1 : 0;
    }
    way.back.set(key, a);
    return a;
  }

  // Across rows, a dynamic programme picks which bands hold rows so that no row stands in another's aisle;
  // along a row, pits go in from the left wherever a pit and the aisle in front of it are clear, skipping
  // the cross-aisle strips.
  function fitRows(way, P, A, Q, cross, C, off) {
    const { W, H } = way, T = cross ? cross * P + C : 0, rowCache = new Map();
    function row(y, up) {
      const key = y * 2 + (up ? 1 : 0);
      if (rowCache.has(key)) return rowCache.get(key);
      const nxt = okRow(way, y, up, P, Q), xs = [], SW = way.SW, W1 = W + 1, by = up ? y + P : y - 1;
      const b0 = by * W1, b1 = (by + 1) * W1, edge = by < 0 || by >= H;
      let x = 0;
      while (x + P <= W) {
        x = nxt[x];
        if (x + P > W) break;
        if (T) {
          const pos = (((x - off) % T) + T) % T;
          if (pos > (cross - 1) * P) {                 // would reach into a cross aisle, unless backed by a wall
            const backed = edge || SW[b1 + x + P] - SW[b0 + x + P] - SW[b1 + x] + SW[b0 + x] >= BACKED * P;
            if (!backed) { x++; continue; }
          }
        }
        xs.push(x); x += P;
      }
      rowCache.set(key, xs);
      return xs;
    }
    // State: y, r = empty band above y (capped at A), need = the last row faces down and still needs its
    // aisle. Rows: "up" needs r >= A; "down" needs need = 0 and sets need.
    const R = A + 1, N = (H + 1) * R * 2;
    const best = new Int32Array(N).fill(-1), from = new Int32Array(N).fill(-1), act = new Int8Array(N);
    const id = (y, r, n) => (y * R + r) * 2 + n;
    best[0] = 0;
    for (let y = 0; y < H; y++) {
      const base = y * R * 2, up = y + P <= H ? row(y, true).length : 0, dn = y + P <= H ? row(y, false).length : 0;
      const tu = (y + P) * R * 2, td = tu + 1;
      for (let r = 0; r <= A; r++) for (let n = 0; n < 2; n++) {
        const s = base + r * 2 + n, v = best[s];
        if (v < 0) continue;
        const r2 = r + 1 < A ? r + 1 : A, n2 = n && r + 1 < A ? 1 : 0, t0 = ((y + 1) * R + r2) * 2 + n2;
        if (v > best[t0]) { best[t0] = v; from[t0] = s; act[t0] = 0; }
        if (r >= A && up && v + up > best[tu]) { best[tu] = v + up; from[tu] = s; act[tu] = 1; }
        if ((!n || r >= A) && dn && v + dn > best[td]) { best[td] = v + dn; from[td] = s; act[td] = 2; }
      }
    }
    let end = -1, top = -1;
    for (let r = 0; r <= A; r++) for (let n = 0; n < 2; n++) {
      const s = id(H, r, n);
      if (best[s] > top) { top = best[s]; end = s; }
    }
    const rows = [];
    let backed = 0;
    for (let s = end; s >= 0 && from[s] >= 0; s = from[s]) {
      if (act[s] === 1 || act[s] === 2) {
        const y = Math.floor(from[s] / 2 / R), up = act[s] === 1, xs = row(y, up), bk = backRow(way, y, up, P);
        rows.push({ y, up, xs, bk: xs.map((x) => bk[x]) });
        for (const x of xs) backed += bk[x];
      }
    }
    rows.reverse();
    return { count: Math.max(0, top), rows, backed };
  }

  // Drop pits whose aisle doesn't connect, at least Q wide, to an exit. pits: [x, y, face, ...] in cells.
  function prune(pits, walkOK, exitOK, W, H, P, Q) {
    const n = W * H, free = new Uint8Array(n);
    for (let k = 0; k < n; k++) free[k] = walkOK[k];
    for (const [x, y] of pits) for (let j = y; j < y + P; j++) free.fill(0, j * W + x, j * W + x + P);
    // chamfer distance (3 per step, 4 per diagonal) to the nearest blocked cell; outside counts as blocked
    const BIG = 1 << 28, d = new Int32Array(n);
    for (let k = 0; k < n; k++) d[k] = free[k] ? BIG : 0;
    const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : d[y * W + x]);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = y * W + x;
      if (!d[k]) continue;
      d[k] = Math.min(d[k], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
    }
    for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
      const k = y * W + x;
      if (!d[k]) continue;
      d[k] = Math.min(d[k], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
    }
    const half = Math.floor(Q / 2), core = new Uint8Array(n);
    for (let k = 0; k < n; k++) core[k] = d[k] >= 3 * half ? 1 : 0;
    // core cells within reach of an exit, then everything along the core from them
    const reach = new Int16Array(n).fill(-1), q = new Int32Array(n);
    let qh = 0, qt = 0;
    for (let k = 0; k < n; k++) if (exitOK[k] && free[k]) { reach[k] = 0; q[qt++] = k; }
    const lim = half + 2;
    const R = new Uint8Array(n), stack = new Int32Array(n);
    let sp = 0;
    while (qh < qt) {
      const k = q[qh++], x = k % W, dist = reach[k];
      if (core[k] && !R[k]) { R[k] = 1; stack[sp++] = k; }
      if (dist >= lim) continue;
      for (const m of [x > 0 ? k - 1 : -1, x < W - 1 ? k + 1 : -1, k - W, k + W]) {
        if (m < 0 || m >= n || !free[m] || reach[m] >= 0) continue;
        reach[m] = dist + 1; q[qt++] = m;
      }
    }
    while (sp) {
      const k = stack[--sp], x = k % W;
      for (const m of [x > 0 ? k - 1 : -1, x < W - 1 ? k + 1 : -1, k - W, k + W]) {
        if (m < 0 || m >= n || !core[m] || R[m]) continue;
        R[m] = 1; stack[sp++] = m;
      }
    }
    // a pit stays if the middle line of the aisle in front of it is on the connected core
    return pits.filter(([x, y, face]) => {
      for (let i = 0; i < P; i++) {
        let cx, cy;
        if (face === 0) { cx = x + i; cy = y - 1 - half; }
        else if (face === 2) { cx = x + i; cy = y + P + half; }
        else if (face === 3) { cx = x - 1 - half; cy = y + i; }
        else { cx = x + P + half; cy = y + i; }
        if (cx >= 0 && cy >= 0 && cx < W && cy < H && R[cy * W + cx]) return true;
      }
      return false;
    });
  }

  // The best arrangements for one region, each as pits [x, y, face, backed] in cells.
  function fitPart(pitOK, walkOK, exitOK, W, H, prm) {
    const { P, A, Q, cross, C, T, step, LAMBDA } = prm;
    const SP = integral(pitOK, W, H), SW = integral(walkOK, W, H), SX = exitOK ? integral(exitOK, W, H) : null;
    const spots = prm.variants.some((v) => v.length) ? wallSpots(W, H, P, Q, SP, SW, SX) : null;
    const groups = [];
    for (const faces of prm.variants) {
      const fr = faces.length ? frame(walkOK, W, H, P, A, Q, faces, spots) : { pits: [], occ: null };
      if (faces.length && !fr.pits.length) continue;
      let pk = pitOK, wk = walkOK;
      if (fr.occ) {
        pk = new Uint8Array(W * H); wk = new Uint8Array(W * H);
        for (let k = 0; k < W * H; k++) { pk[k] = pitOK[k] && !fr.occ[k] ? 1 : 0; wk[k] = walkOK[k] && fr.occ[k] !== 1 ? 1 : 0; }
      }
      for (const tr of [false, true]) {
        if ((prm.dir === "ew" && tr) || (prm.dir === "ns" && !tr)) continue;
        const way = makeWay(pk, wk, W, H, tr);
        let top = null;
        const tryOff = (off) => {
          const r = fitRows(way, P, A, Q, cross, C, off);
          const c = { faces, fr, tr, r, off, count: fr.pits.length + r.count, backed: fr.pits.length + r.backed };
          c.score = c.count + LAMBDA * c.backed;
          if (!top || c.score > top.score) top = c;
        };
        // cross-aisle positions: every pit's width, then half a pit either side of the best
        for (let off = 0; off < (T || 1); off += P) tryOff(off);
        if (T && step < P) { const o = top.off; tryOff((o + step) % T); tryOff((o - step + T) % T); }
        groups.push(top);
      }
    }
    return groups.map((c) => {
      const pits = c.fr.pits.slice();
      for (const rw of c.r.rows) rw.xs.forEach((x, i) => {
        if (!c.tr) pits.push([x, rw.y, rw.up ? 0 : 2, rw.bk[i]]);
        else pits.push([rw.y, x, rw.up ? 3 : 1, rw.bk[i]]);
      });
      const dir = (c.tr ? "rows run north–south" : "rows run east–west") + (c.fr.pits.length ? ", walls lined" : "");
      return { pits, dir, score: rank(pits, P, LAMBDA, prm.GROUP), tag: `${c.faces.join("") || "-"}${c.tr ? "NS" : "EW"}:${c.count}/${c.backed}` };
    }).sort((a, b) => b.score - a.score);
  }

  // Where the area's width changes sharply (the corner of an L, bays opening off a strip): lines across
  // which the two sides may do better fitted on their own, each with its own row direction.
  function findCuts(walkOK, W, H, P, max) {
    const out = [];
    for (const axis of ["y", "x"]) {
      const n = axis === "y" ? H : W, prof = new Float64Array(n + 1);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (walkOK[y * W + x]) prof[(axis === "y" ? y : x) + 1]++;
      for (let i = 1; i <= n; i++) prof[i] += prof[i - 1];          // running total
      const mean = (a, b) => (prof[b] - prof[a]) / (b - a);
      const d = new Float64Array(n);
      for (let i = P; i + P <= n; i++) d[i] = Math.abs(mean(i - P, i) - mean(i, i + P));
      for (let i = P; i + P <= n; i++) {
        if (d[i] < 2 * P) continue;                                     // a change of at least 2 pits' width
        let peak = true;
        for (let j = Math.max(P, i - P); j <= Math.min(n - P, i + P); j++) if (d[j] > d[i] || (d[j] === d[i] && j < i)) { peak = false; break; }
        if (peak) out.push({ axis, at: i, d: d[i] });
      }
    }
    return out.sort((a, b) => b.d - a.d).slice(0, max);
  }

  // How an arrangement ranks: pits, plus wallWeight for each with its back to a wall, not counting pits
  // that stand alone (no pit beside them and no wall behind): those fill a gap but shouldn't decide the layout.
  function rank(pits, P, LAMBDA, GROUP) {
    const n = pits.length, up = Array.from({ length: n }, (_, i) => i), size = new Int32Array(n).fill(1);
    const find = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) {
      const p = pits[i], q = pits[k];
      const ox = Math.min(p[0], q[0]) + P - Math.max(p[0], q[0]), oy = Math.min(p[1], q[1]) + P - Math.max(p[1], q[1]);
      if ((ox >= P / 2 && Math.abs(oy) <= 1) || (oy >= P / 2 && Math.abs(ox) <= 1)) {   // side by side
        const a = find(i), b = find(k);
        if (a !== b) { up[b] = a; size[a] += size[b]; }
      }
    }
    let score = 0;
    for (let i = 0; i < n; i++) {
      const b = pits[i][3], g = find(i);
      if (size[g] === 1 && !b) continue;          // alone in the floor: kept, but not counted
      score += 1 + LAMBDA * b;
      if (g === i) score -= GROUP;                // each separate run of pits
    }
    return score;
  }


  function crop(m, W, x0, y0, w, h) {
    const o = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) o[j * w + i] = m[(y0 + j) * W + x0 + i];
    return o;
  }

  function fit(pitOK, walkOK, W, H, cell, opts, exitOK) {
    opts = opts || {};
    const P = Math.round((opts.pit || 3) / cell);
    const A = Math.ceil((opts.aisle || 2.7) / cell - 1e-6);
    const Q = Math.min(A, Math.ceil((opts.pinch || 2.5) / cell - 1e-6));
    const cross = Math.max(0, Math.round(opts.crossEvery || 0));
    const C = Math.ceil((opts.crossAisle || opts.aisle || 2.7) / cell - 1e-6);
    const T = cross ? cross * P + C : 0;
    const prm = { P, A, Q, cross, C, T, step: Math.max(1, Math.round(P / 2)), dir: opts.dir,
      LAMBDA: opts.wallWeight != null ? +opts.wallWeight : 0.5,
      GROUP: opts.groupCost != null ? +opts.groupCost : 0.5,
      variants: opts.walls === false ? [[]] : [[], [2, 0, 1, 3], [1, 3, 2, 0], [1, 3], [2, 0]] };
    let hasExit = false;
    if (exitOK) for (let k = 0; k < W * H && !hasExit; k++) if (exitOK[k] && walkOK[k]) hasExit = true;
    const ex = hasExit ? exitOK : null;

    // the whole part, and the part cut in two at each likely line
    const options = fitPart(pitOK, walkOK, ex, W, H, prm).slice(0, hasExit ? 6 : 1).map((c) => ({ ...c, cut: null }));
    if (opts.cuts !== false) {
      for (const cut of findCuts(walkOK, W, H, P, opts.maxCuts || 2)) {
        const pits = [], dirs = [];
        let score = 0;
        for (const side of [0, 1]) {
          const x0 = cut.axis === "x" && side ? cut.at : 0, x1 = cut.axis === "x" && !side ? cut.at : W;
          const y0 = cut.axis === "y" && side ? cut.at : 0, y1 = cut.axis === "y" && !side ? cut.at : H;
          const w = x1 - x0, h = y1 - y0, pk = crop(pitOK, W, x0, y0, w, h), wk = crop(walkOK, W, x0, y0, w, h);
          // the cut line is an open edge: people can walk across it to the other side
          const xk = ex ? crop(ex, W, x0, y0, w, h) : new Uint8Array(w * h);
          for (let t = 0; t < (cut.axis === "y" ? w : h); t++) {
            const i = cut.axis === "y" ? t : side ? 0 : w - 1, j = cut.axis === "y" ? (side ? 0 : h - 1) : t, k = j * w + i;
            if (wk[k]) xk[k] = 1;
          }
          const best = fitPart(pk, wk, xk, w, h, prm)[0];
          if (!best) continue;
          for (const [x, y, f, b] of best.pits) pits.push([x + x0, y + y0, f, b]);
          if (best.pits.length) dirs.push(best.dir);
          score += best.score;
        }
        options.push({ pits, score, cut, tag: `cut ${cut.axis}=${cut.at}`,
          dir: [...new Set(dirs)].length > 1 ? "each side fitted on its own" : dirs[0] || "" });
      }
    }
    options.sort((a, b) => b.score - a.score);
    let best = null;
    for (const c of options.slice(0, hasExit ? 8 : 1)) {
      const kept = hasExit ? prune(c.pits, walkOK, exitOK, W, H, P, Q) : c.pits;
      const score = rank(kept, P, prm.LAMBDA, prm.GROUP);
      if (!best || score > best.score) best = { c, kept, raw: c.pits.length, score };
    }
    const pm = P * cell, walls = best.kept.filter((p) => p[3]).length;
    return {
      pits: best.kept.map(([x, y, f]) => [x * cell, y * cell, pm, pm, f]),
      dir: best.c.dir, count: best.kept.length, dropped: best.raw - best.kept.length, checked: hasExit, walls, score: best.score,
      info: opts.debug ? options.map((o) => `${o.tag}=${o.score.toFixed(1)}`) : undefined,
    };
  }

  // connected components of a mask (4-neighbour), each as { x0, y0, W, H, free }
  function components(mask, W, H, minCells) {
    const seen = new Uint8Array(W * H), out = [], stack = new Int32Array(W * H);
    for (let i = 0; i < W * H; i++) {
      if (!mask[i] || seen[i]) continue;
      let sp = 0, x0 = W, y0 = H, x1 = 0, y1 = 0, n = 0;
      const cells = [];
      stack[sp++] = i; seen[i] = 1;
      while (sp) {
        const j = stack[--sp], x = j % W, y = (j - x) / W;
        cells.push(j); n++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && mask[j - 1] && !seen[j - 1]) { seen[j - 1] = 1; stack[sp++] = j - 1; }
        if (x < W - 1 && mask[j + 1] && !seen[j + 1]) { seen[j + 1] = 1; stack[sp++] = j + 1; }
        if (y > 0 && mask[j - W] && !seen[j - W]) { seen[j - W] = 1; stack[sp++] = j - W; }
        if (y < H - 1 && mask[j + W] && !seen[j + W]) { seen[j + W] = 1; stack[sp++] = j + W; }
      }
      if (n < (minCells || 1)) continue;
      const cw = x1 - x0 + 1, ch = y1 - y0 + 1, free = new Uint8Array(cw * ch);
      for (const j of cells) { const x = j % W, y = (j - x) / W; free[(y - y0) * cw + (x - x0)] = 1; }
      out.push({ x0, y0, W: cw, H: ch, free, cells: n });
    }
    return out;
  }

  // Fit one level of a draft. All geometry in plan metres:
  //   job.shapes  the pit areas, in order ({ rect: [x, y, w, h] } or { poly: [x0, y0, x1, y1, ...], bb })
  //   job.others  other items' areas (no pits; aisles may cross them)
  //   job.clear   rects kept clear (no pits; aisles may cross them)
  //   job.doors   door zones (as clear, and people get out through them)
  //   job.blocks  solid rects (neither)
  //   job.ob      the level's obstacle mask { m, w, h, x0, y0, px }: 255 wall or column, 128 kept clear
  //   job.fit     fitter settings; job.grid  cells per metre (10)
  // -> { parts: [{ count, dir, m2, dropped, checked }], pits: [[x, y, w, h, part, face]] }
  function fitLevel(job) {
    const GRID = job.grid || 10, ob = job.ob, mine = job.shapes;
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const g of mine) {
      const bb = g.rect ? [g.rect[0], g.rect[1], g.rect[0] + g.rect[2], g.rect[1] + g.rect[3]] : g.bb;
      bx0 = Math.min(bx0, bb[0]); by0 = Math.min(by0, bb[1]); bx1 = Math.max(bx1, bb[2]); by1 = Math.max(by1, bb[3]);
    }
    const gx0 = Math.floor(bx0) - 1, gy0 = Math.floor(by0) - 1;
    const GW = Math.ceil((bx1 - gx0 + 1) * GRID), GH = Math.ceil((by1 - gy0 + 1) * GRID), N = GW * GH;
    // paint the shapes onto the grid exactly (a cell belongs to a shape if its centre is inside)
    const owner = new Uint16Array(N), other = new Uint8Array(N), block = new Uint8Array(N);
    const doorz = new Uint8Array(N), hard = new Uint8Array(N), clear = new Uint8Array(N);
    const paint = (arr, gm, v) => {
      if (gm.rect) {
        const [x, y, w, h] = gm.rect;
        const i0 = Math.max(0, Math.round((x - gx0) * GRID)), i1 = Math.min(GW, Math.round((x + w - gx0) * GRID));
        const j0 = Math.max(0, Math.round((y - gy0) * GRID)), j1 = Math.min(GH, Math.round((y + h - gy0) * GRID));
        for (let j = j0; j < j1; j++) arr.fill(v, j * GW + i0, j * GW + Math.max(i0, i1));
        return;
      }
      const P = gm.poly, xs = [];
      for (let j = 0; j < GH; j++) {
        const yc = gy0 + (j + 0.5) / GRID;
        if (yc < gm.bb[1] || yc > gm.bb[3]) continue;
        xs.length = 0;
        for (let a = 0, b = P.length - 2; a < P.length; b = a, a += 2) {
          const y1 = P[b + 1], y2 = P[a + 1];
          if ((y1 > yc) !== (y2 > yc)) xs.push(P[b] + ((yc - y1) * (P[a] - P[b])) / (y2 - y1));
        }
        xs.sort((p, q) => p - q);
        for (let t = 0; t + 1 < xs.length; t += 2) {
          const i0 = Math.max(0, Math.ceil((xs[t] - gx0) * GRID - 0.5)), i1 = Math.min(GW, Math.ceil((xs[t + 1] - gx0) * GRID - 0.5));
          if (i1 > i0) arr.fill(v, j * GW + i0, j * GW + i1);
        }
      }
    };
    // which pit shape each cell is in (the later one where they overlap); other items' areas, door zones
    // and fire-equipment clearances (no pits, aisles allowed); solid blocks (neither)
    mine.forEach((gm, k) => paint(owner, gm, k + 1));
    for (const gm of job.others || []) paint(other, gm, 1);
    for (const r of job.clear || []) paint(other, { rect: r }, 1);
    for (const r of job.doors || []) { paint(other, { rect: r }, 1); paint(doorz, { rect: r }, 1); }
    for (const r of job.blocks || []) paint(block, { rect: r }, 1);
    for (let j = 0; j < GH; j++) {
      const oy = ob ? Math.floor((gy0 + (j + 0.5) / GRID - ob.y0) * ob.px) : -1;
      for (let i = 0; i < GW; i++) {
        const k = j * GW + i;
        const ox = ob ? Math.floor((gx0 + (i + 0.5) / GRID - ob.x0) * ob.px) : -1;
        const o = ob && ox >= 0 && oy >= 0 && ox < ob.w && oy < ob.h ? ob.m[oy * ob.w + ox] : 0;
        if (o > 192 || block[k]) hard[k] = 1;                            // wall, column, void, solid block
        else if (o > 64) clear[k] = 1;                                   // kept clear around fire equipment
      }
    }
    // a clicked room's outline stops short of its walls (rooms are traced on a 0.2 m grid): grow it up to
    // 0.4 m through floor that isn't wall, column or another shape
    const roomIds = new Set();
    mine.forEach((gm, k) => { if (gm.poly) roomIds.add(k + 1); });
    if (roomIds.size) {
      let front = [];
      for (let k = 0; k < N; k++) if (roomIds.has(owner[k])) front.push(k);
      for (let step = 0; step < Math.round(0.4 * GRID); step++) {
        const next = [];
        for (const k of front) {
          const i = k % GW;
          for (const m of [i > 0 ? k - 1 : -1, i < GW - 1 ? k + 1 : -1, k - GW, k + GW]) {
            if (m < 0 || m >= N || owner[m] || hard[m]) continue;
            owner[m] = owner[k]; next.push(m);
          }
        }
        front = next;
      }
    }
    const walk = new Uint8Array(N), pit = new Uint8Array(N);
    for (let k = 0; k < N; k++) {
      if (!owner[k] || hard[k]) continue;
      walk[k] = 1;
      if (!clear[k] && !other[k]) pit[k] = 1;
    }
    // where people get out: in front of a door, or an edge of the area that opens onto more floor
    // (at least 0.6 m of it, so the gap between a room outline and its wall doesn't count)
    const exit = new Uint8Array(N), reach = Math.round(0.6 * GRID);
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      const k = j * GW + i;
      if (!walk[k]) continue;
      if (doorz[k]) { exit[k] = 1; continue; }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = i + dx, nj = j + dy;
        if (ni < 0 || nj < 0 || ni >= GW || nj >= GH || owner[nj * GW + ni]) continue;
        let open = true;
        for (let t = 1; t <= reach && open; t++) {
          const ti = i + dx * t, tj = j + dy * t;
          if (ti < 0 || tj < 0 || ti >= GW || tj >= GH || hard[tj * GW + ti]) open = false;
        }
        if (open) { exit[k] = 1; break; }
      }
    }
    const comps = components(walk, GW, GH, 9 * GRID * GRID).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    const out = { parts: [], pits: [] };
    for (const c of comps) {
      const n = c.W * c.H, sub = new Uint8Array(n), ex = new Uint8Array(n), own = new Uint16Array(n), owners = new Set();
      for (let j = 0; j < c.H; j++) for (let i = 0; i < c.W; i++) {
        const k = j * c.W + i, K = (c.y0 + j) * GW + c.x0 + i;
        if (!c.free[k]) continue;
        if (pit[K]) sub[k] = 1;
        if (exit[K]) ex[k] = 1;
        own[k] = owner[K];
        if (owner[K]) owners.add(owner[K]);
      }
      let r = fit(sub, c.free, c.W, c.H, 1 / GRID, job.fit, ex);
      if (r.info) r.info = [`whole ${r.score.toFixed(1)}: ` + r.info.slice(0, 5).join(" ")];
      if (owners.size > 1) {
        // where several areas touch, also fit each on its own (each can take its own row direction);
        // for each, the floor of the areas next to it counts as an open edge
        const alt = { pits: [], count: 0, dropped: 0, checked: true, score: 0, dirs: new Set() };
        for (const o of owners) {
          const ps = new Uint8Array(n), ws = new Uint8Array(n), xo = new Uint8Array(n);
          for (let j = 0; j < c.H; j++) for (let i = 0; i < c.W; i++) {
            const k = j * c.W + i;
            if (!c.free[k] || own[k] !== o) continue;
            ws[k] = 1; ps[k] = sub[k]; xo[k] = ex[k];
            if (!xo[k]) for (const m of [i > 0 ? k - 1 : -1, i < c.W - 1 ? k + 1 : -1, k - c.W, k + c.W]) {
              if (m >= 0 && m < n && c.free[m] && own[m] !== o) { xo[k] = 1; break; }
            }
          }
          const q = fit(ps, ws, c.W, c.H, 1 / GRID, job.fit, xo);
          alt.pits.push(...q.pits); alt.count += q.count; alt.dropped += q.dropped; alt.score += q.score;
          if (q.info) (alt.info = alt.info || []).push(`[${o}] ` + q.info.slice(0, 4).join(" "));
          alt.checked = alt.checked && q.checked;
          if (q.count) alt.dirs.add(q.dir);
        }
        if (alt.score > r.score) r = { ...alt, dir: alt.dirs.size > 1 ? "each area fitted on its own" : [...alt.dirs][0] || r.dir };
      }
      const part = out.parts.length;
      out.parts.push({ count: r.count, dir: r.dir, m2: c.cells / (GRID * GRID), dropped: r.dropped, checked: r.checked,
        info: r.info && [`score ${r.score.toFixed(1)}`, ...r.info] });
      for (const [x, y, w, h, f] of r.pits) {
        out.pits.push([+(gx0 + (c.x0 + x * GRID) / GRID).toFixed(2), +(gy0 + (c.y0 + y * GRID) / GRID).toFixed(2), w, h, part, f]);
      }
    }
    return out;
  }

  const api = { fit, fitLevel, components };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CMFit = api;
  // as a worker (the site runs the fitter off the page's thread where it can): one level per message
  if (typeof window === "undefined" && typeof importScripts === "function") {
    root.onmessage = (e) => {
      const { id, job } = e.data;
      try { root.postMessage({ id, result: fitLevel(job) }); }
      catch (err) { root.postMessage({ id, error: String((err && err.message) || err) }); }
    };
  }
})(typeof window !== "undefined" ? window : this);
