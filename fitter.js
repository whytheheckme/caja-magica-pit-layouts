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
  // A pit's footprint by face (the side its aisle is on: 0 north, 1 east, 2 south, 3 west): its front, PW,
  // runs along the aisle; its depth, PD, away from it.
  const dimsOf = (PW, PD) => (f) => (f === 0 || f === 2 ? [PW, PD] : [PD, PW]);
  // the aisle in front of a pit, the strip of cells right behind it, and its own back edge, by face
  const aisleOf = (f, x, y, w, h, Q) => (f === 2 ? [x, y + h, w, Q] : f === 0 ? [x, y - Q, w, Q] : f === 1 ? [x + w, y, Q, h] : [x - Q, y, Q, h]);
  const backOf = (f, x, y, w, h) => (f === 2 ? [x, y - 1, w, 1] : f === 0 ? [x, y + h, w, 1] : f === 1 ? [x - 1, y, 1, h] : [x + w, y, 1, h]);
  const edgeOf = (f, x, y, w, h) => (f === 2 ? [x, y, w, 1] : f === 0 ? [x, y + h - 1, w, 1] : f === 1 ? [x, y, 1, h] : [x + w - 1, y, 1, h]);
  const behind = (f, x, y, w, h, d) => (f === 2 ? [x, y - d, w, d] : f === 0 ? [x, y + h, w, d] : f === 1 ? [x - d, y, d, h] : [x + w, y, d, h]);
  const sideOf = (f, x, y, w, h) => (f === 0 || f === 2 ? [[x - 1, y, 1, h], [x + w, y, 1, h]] : [[x, y - 1, w, 1], [x, y + h, w, 1]]);
  const BACKED = 0.6;   // share of a pit's back that must be against a wall or the area's edge
  const FRONT = 2 / 3;  // share of a pit's front that must open straight onto clear aisle
  // how many lines straight out from a pit's front are clear for the depth of its aisle
  function frontClear(S, W, H, f, a) {
    let n = 0;
    if (f === 0 || f === 2) { for (let i = 0; i < a[2]; i++) if (!blockedIn(S, W, H, a[0] + i, a[1], 1, a[3])) n++; }
    else for (let j = 0; j < a[3]; j++) if (!blockedIn(S, W, H, a[0], a[1] + j, a[2], 1)) n++;
    return n;
  }
  const rectCells = (W, H, r, fn) => {
    for (let j = Math.max(0, r[1]); j < Math.min(H, r[1] + r[3]); j++) for (let i = Math.max(0, r[0]); i < Math.min(W, r[0] + r[2]); i++) fn(j * W + i);
  };

  // Pits along the walls, facing in. faces: the order to line them (2 = north walls, pits facing south;
  // 0 = south walls; 1 = west walls; 3 = east walls). Each goes where a pit and its aisle fit, its back is
  // against a wall (not open floor at the edge of the area), and it doesn't stand in an earlier pit's aisle.
  // Where a wall pit could go for each face, in the order to try them (along the wall, nearest first).
  function wallSpots(W, H, prm, SP, SW, SX) {
    const { Q, NEED, dims } = prm, spots = {};
    for (const f of [0, 1, 2, 3]) {
      const [w, h] = dims(f), len = f === 0 || f === 2 ? w : h, list = [];
      for (let y = 0; y + h <= H; y++) for (let x = 0; x + w <= W; x++) {
        if (blockedIn(SP, W, H, x, y, w, h)) continue;                // pit cells all free
        const b = backOf(f, x, y, w, h);
        if (blockedIn(SW, W, H, b[0], b[1], b[2], b[3]) < BACKED * len) continue;
        if (SX) {
          const e = edgeOf(f, x, y, w, h), exits = len - blockedIn(SX, W, H, e[0], e[1], e[2], e[3]);
          if (exits > 0.4 * len) continue;               // its back would be to open floor, not a wall
          const z = behind(f, x, y, w, h, prm.GAP), open = z[2] * z[3] - blockedIn(SX, W, H, z[0], z[1], z[2], z[3]);
          if (open >= 0.1 * len) continue;               // or partly to a doorway or opening
        }
        const a = aisleOf(f, x, y, w, h, Q);
        if (blockedIn(SW, W, H, a[0], a[1], a[2], a[3]) && frontClear(SW, W, H, f, a) < NEED) continue;
        list.push([x, y]);
      }
      const key = f === 2 ? ([x, y]) => y * W + x : f === 0 ? ([x, y]) => (H - y) * W + x
        : f === 1 ? ([x, y]) => x * H + y : ([x, y]) => (W - x) * H + y;
      spots[f] = list.sort((p, q) => key(p) - key(q));
    }
    return spots;
  }
  // lines straight out from a pit's front, clear of walls and of pits already placed (occ 1)
  function frontFree(occ, walkOK, W, H, f, a) {
    let n = 0;
    const along = f === 0 || f === 2, len = along ? a[2] : a[3], dep = along ? a[3] : a[2];
    for (let t = 0; t < len; t++) {
      let ok = true;
      for (let s = 0; s < dep && ok; s++) {
        const i = along ? a[0] + t : a[0] + s, j = along ? a[1] + s : a[1] + t;
        if (i < 0 || j < 0 || i >= W || j >= H) { ok = false; break; }
        const k = j * W + i;
        if (!walkOK[k] || occ[k] === 1) ok = false;
      }
      if (ok) n++;
    }
    return n;
  }
  function frame(walkOK, W, H, prm, faces, spots) {
    const { A, Q, NEED, dims } = prm, occ = new Uint8Array(W * H), pits = [];   // occ: 1 pit, 2 aisle kept clear for it
    for (const f of faces) {
      const [w, h] = dims(f);
      for (const [x, y] of spots[f]) {
        let ok = true;
        for (let j = y; j < y + h && ok; j++) for (let i = x; i < x + w; i++) if (occ[j * W + i]) { ok = false; break; }
        if (!ok || frontFree(occ, walkOK, W, H, f, aisleOf(f, x, y, w, h, Q)) < NEED) continue;
        for (let j = y; j < y + h; j++) occ.fill(1, j * W + x, j * W + x + w);
        rectCells(W, H, aisleOf(f, x, y, w, h, A), (k) => { if (!occ[k] && walkOK[k]) occ[k] = 2; });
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
    const run = new Uint16Array(w * h);               // walkable cells in a row straight up from here, this one included
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = y * w + x;
      run[k] = wk[k] ? (y ? Math.min(65535, run[k - w] + 1) : 1) : 0;
    }
    return { tr, W: w, H: h, SP: integral(pk, w, h), SW: integral(wk, w, h), run, ok: new Map(), back: new Map() };
  }
  function okRow(way, y, up, prm) {
    const key = y * 2 + (up ? 1 : 0);
    let a = way.ok.get(key);
    if (a) return a;
    const { PW, PD, Q, NEED } = prm, { W, H, SP, SW } = way, ay = up ? y - Q : y + PD;
    a = new Int32Array(W + 1).fill(W);                 // a[x] = the first x' >= x where a pit and its aisle fit
    if (y + PD <= H && ay >= 0 && ay + Q <= H) {
      const W1 = W + 1, p0 = y * W1, p1 = (y + PD) * W1, run = way.run, r0 = (ay + Q - 1) * W;
      const cc = new Int32Array(W + 1);                // clear aisle columns before x
      for (let x = 0; x < W; x++) cc[x + 1] = cc[x] + (run[r0 + x] >= Q ? 1 : 0);
      for (let x = W - PW; x >= 0; x--) {
        const free = SP[p1 + x + PW] - SP[p0 + x + PW] - SP[p1 + x] + SP[p0 + x] === 0 && cc[x + PW] - cc[x] >= NEED;
        a[x] = free ? x : a[x + 1];
      }
    }
    way.ok.set(key, a);
    return a;
  }
  function backRow(way, y, up, prm) {
    const key = y * 2 + (up ? 1 : 0);
    let a = way.back.get(key);
    if (a) return a;
    const { PW, PD } = prm, { W, H, SW } = way, by = up ? y + PD : y - 1;
    a = new Uint8Array(W);
    if (by < 0 || by >= H) a.fill(1);
    else {
      const W1 = W + 1, b0 = by * W1, b1 = (by + 1) * W1;
      for (let x = 0; x + PW <= W; x++) a[x] = SW[b1 + x + PW] - SW[b0 + x + PW] - SW[b1 + x] + SW[b0 + x] >= BACKED * PW ? 1 : 0;
    }
    way.back.set(key, a);
    return a;
  }

  // Across rows, a dynamic programme picks which bands hold rows so that no row stands in another's aisle;
  // along a row, pits go in from the left wherever a pit and the aisle in front of it are clear, skipping
  // the cross-aisle strips.
  function fitRows(way, prm, off) {
    const { PW, PD, A, cross, C } = prm, { W, H } = way, T = cross ? cross * PW + C : 0, rowCache = new Map();
    function row(y, up) {
      const key = y * 2 + (up ? 1 : 0);
      if (rowCache.has(key)) return rowCache.get(key);
      const nxt = okRow(way, y, up, prm), xs = [], SW = way.SW, W1 = W + 1, by = up ? y + PD : y - 1;
      const b0 = by * W1, b1 = (by + 1) * W1, edge = by < 0 || by >= H;
      let x = 0;
      while (x + PW <= W) {
        x = nxt[x];
        if (x + PW > W) break;
        if (T) {
          const pos = (((x - off) % T) + T) % T;
          if (pos > (cross - 1) * PW) {                // would reach into a cross aisle, unless backed by a wall
            const backed = edge || SW[b1 + x + PW] - SW[b0 + x + PW] - SW[b1 + x] + SW[b0 + x] >= BACKED * PW;
            if (!backed) { x++; continue; }
          }
        }
        xs.push(x); x += PW;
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
      const base = y * R * 2, up = y + PD <= H ? row(y, true).length : 0, dn = y + PD <= H ? row(y, false).length : 0;
      const tu = (y + PD) * R * 2, td = tu + 1;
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
        const y = Math.floor(from[s] / 2 / R), up = act[s] === 1, xs = row(y, up), bk = backRow(way, y, up, prm);
        rows.push({ y, up, xs, bk: xs.map((x) => bk[x]) });
        for (const x of xs) backed += bk[x];
      }
    }
    rows.reverse();
    return { count: Math.max(0, top), rows, backed };
  }

  // Fill what's left: any pit that fits, faces onto clear aisle, stands in no other pit's aisle, and either
  // has its back to a wall, carries on a row in line (same way round, flush with the pit beside it), or
  // stands back to back with another pit. pits: [x, y, face, backed] in cells.
  function fill(pits, pitOK, walkOK, W, H, prm, SP) {
    const { A, Q, NEED, dims } = prm, occ = new Uint8Array(W * H), face = new Int8Array(W * H).fill(-1), out = pits.slice();
    const place = (x, y, f) => { const [w, h] = dims(f); for (let j = y; j < y + h; j++) { occ.fill(1, j * W + x, j * W + x + w); face.fill(f, j * W + x, j * W + x + w); } };
    const keep = (x, y, f) => { const [w, h] = dims(f); rectCells(W, H, aisleOf(f, x, y, w, h, A), (k) => { if (!occ[k] && walkOK[k]) occ[k] = 2; }); };
    for (const [x, y, f] of out) place(x, y, f);
    for (const [x, y, f] of out) keep(x, y, f);
    const count = (r, test) => { let n = 0; rectCells(W, H, r, (k) => { if (test(k)) n++; }); return n; };
    const outside = (r) => r[2] * r[3] - Math.max(0, Math.min(W, r[0] + r[2]) - Math.max(0, r[0])) * Math.max(0, Math.min(H, r[1] + r[3]) - Math.max(0, r[1]));
    const opp = [2, 3, 0, 1], empty = new Uint8Array(W * H);
    let SO = null;
    const rebuild = () => { for (let k = 0; k < W * H; k++) empty[k] = occ[k] ? 0 : 1; SO = integral(empty, W, H); };
    rebuild();
    for (const f of [2, 0, 1, 3]) {
      const [w, h] = dims(f), len = f === 0 || f === 2 ? w : h, wid = f === 0 || f === 2 ? h : w;
      for (let y = 0; y + h <= H; y++) for (let x = 0; x + w <= W; x++) {
        if (blockedIn(SP, W, H, x, y, w, h) || blockedIn(SO, W, H, x, y, w, h)) continue;
        const b = backOf(f, x, y, w, h);
        const wall = count(b, (k) => !walkOK[k]) + outside(b) >= BACKED * len;
        if (!wall && count(b, (k) => face[k] === opp[f]) < len - 1
          && !sideOf(f, x, y, w, h).some((r) => count(r, (k) => face[k] === f) >= wid - 1)) continue;
        if (frontFree(occ, walkOK, W, H, f, aisleOf(f, x, y, w, h, Q)) < NEED) continue;
        out.push([x, y, f, wall ? 1 : 0]);
        place(x, y, f); keep(x, y, f); rebuild();
      }
    }
    return out;
  }

  // Drop pits whose aisle doesn't connect, at least Q wide, to an exit. pits: [x, y, face, ...] in cells.
  function prune(pits, walkOK, exitOK, W, H, prm) {
    const { Q, dims } = prm, n = W * H, free = new Uint8Array(n);
    for (let k = 0; k < n; k++) free[k] = walkOK[k];
    for (const [x, y, f] of pits) { const [w, h] = dims(f); for (let j = y; j < y + h; j++) free.fill(0, j * W + x, j * W + x + w); }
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
      const [w, h] = dims(face), len = face === 0 || face === 2 ? w : h;
      for (let i = 0; i < len; i++) {
        let cx, cy;
        if (face === 0) { cx = x + i; cy = y - 1 - half; }
        else if (face === 2) { cx = x + i; cy = y + h + half; }
        else if (face === 3) { cx = x - 1 - half; cy = y + i; }
        else { cx = x + w + half; cy = y + i; }
        if (cx >= 0 && cy >= 0 && cx < W && cy < H && R[cy * W + cx]) return true;
      }
      return false;
    });
  }

  // The best arrangements for one region, each as pits [x, y, face, backed] in cells.
  function fitPart(pitOK, walkOK, exitOK, W, H, prm) {
    const { PW, T, step, LAMBDA } = prm;
    const SP = integral(pitOK, W, H), SW = integral(walkOK, W, H), SX = exitOK ? integral(exitOK, W, H) : null;
    let cells = 0;
    for (let k = 0; k < W * H; k++) cells += walkOK[k];
    // in small rooms also try lining one wall only: the corners matter more there
    const variants = prm.variants.concat(prm.variants.length > 1 && cells < prm.small
      ? [[2], [0], [1], [3], [2, 1], [2, 3], [0, 1], [0, 3]] : []);
    const spots = variants.some((v) => v.length) ? wallSpots(W, H, prm, SP, SW, SX) : null;
    const groups = [];
    for (const faces of variants) {
      const fr = faces.length ? frame(walkOK, W, H, prm, faces, spots) : { pits: [], occ: null };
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
          const r = fitRows(way, prm, off);
          const c = { faces, fr, tr, r, off, count: fr.pits.length + r.count, backed: fr.pits.length + r.backed };
          c.score = c.count + LAMBDA * c.backed;
          if (!top || c.score > top.score) top = c;
        };
        // cross-aisle positions: every pit's width, then half a pit either side of the best
        for (let off = 0; off < (T || 1); off += PW) tryOff(off);
        if (T && step < PW) { const o = top.off; tryOff((o + step) % T); tryOff((o - step + T) % T); }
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
      return { pits, dir, score: rank(pits, prm), tag: `${c.faces.join("") || "-"}${c.tr ? "NS" : "EW"}:${c.count}/${c.backed}` };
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

  // How an arrangement ranks: 1 per pit, plus wallWeight for each with its back to a wall, less groupCost
  // for each separate run of pits. Pits that stand alone (no pit beside them and no wall behind) don't
  // count: they fill a gap but shouldn't decide the layout.
  function rank(pits, prm) {
    const { dims, LAMBDA, GROUP } = prm, n = pits.length, up = Array.from({ length: n }, (_, i) => i), size = new Int32Array(n).fill(1);
    const find = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    const box = pits.map(([x, y, f]) => { const [w, h] = dims(f); return [x, y, w, h]; });
    for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) {
      const p = box[i], q = box[k];
      const ox = Math.min(p[0] + p[2], q[0] + q[2]) - Math.max(p[0], q[0]), oy = Math.min(p[1] + p[3], q[1] + q[3]) - Math.max(p[1], q[1]);
      if ((ox >= Math.min(p[2], q[2]) / 2 && Math.abs(oy) <= 1) || (oy >= Math.min(p[3], q[3]) / 2 && Math.abs(ox) <= 1)) {   // side by side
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

  // Leave out pits standing alone in the floor: no wall behind them and no pit beside or behind them.
  function lone(pits, prm) {
    const { dims } = prm, box = pits.map(([x, y, f]) => { const [w, h] = dims(f); return [x, y, w, h]; });
    const out = pits.filter((p, i) => {
      if (p[3]) return true;
      const a = box[i];
      return box.some((b, k) => {
        if (k === i) return false;
        const ox = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]), oy = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
        return (ox >= Math.min(a[2], b[2]) / 2 && Math.abs(oy) <= 1) || (oy >= Math.min(a[3], b[3]) / 2 && Math.abs(ox) <= 1);
      });
    });
    out.left = pits.length - out.length;
    return out;
  }

  function crop(m, W, x0, y0, w, h) {
    const o = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) o[j * w + i] = m[(y0 + j) * W + x0 + i];
    return o;
  }

  function fit(pitOK, walkOK, W, H, cell, opts, exitOK) {
    opts = opts || {};
    const PW = Math.max(1, Math.round((+opts.pitW || +opts.pit || 3) / cell));
    const PD = Math.max(1, Math.round((+opts.pitD || +opts.pit || 3) / cell));
    const A = Math.ceil((opts.aisle || 2.7) / cell - 1e-6);
    const Q = Math.min(A, Math.ceil((opts.pinch || 2.5) / cell - 1e-6));
    const cross = Math.max(0, Math.round(opts.crossEvery || 0));
    const C = Math.ceil((opts.crossAisle || opts.aisle || 2.7) / cell - 1e-6);
    const T = cross ? cross * PW + C : 0;
    const prm = { PW, PD, A, Q, cross, C, T, step: Math.max(1, Math.round(PW / 2)), dir: opts.dir,
      dims: dimsOf(PW, PD), NEED: Math.ceil(FRONT * PW - 1e-9), small: 600 / (cell * cell), GAP: Math.round(0.6 / cell),
      LAMBDA: opts.wallWeight != null ? +opts.wallWeight : 0.3,
      GROUP: opts.groupCost != null ? +opts.groupCost : 0.5,
      variants: opts.walls === false ? [[]] : [[], [2, 0, 1, 3], [1, 3, 2, 0], [1, 3], [2, 0]] };
    let hasExit = false;
    if (exitOK) for (let k = 0; k < W * H && !hasExit; k++) if (exitOK[k] && walkOK[k]) hasExit = true;
    const ex = hasExit ? exitOK : null;
    const SPall = integral(pitOK, W, H);

    // the whole part, and the part cut in two at each likely line
    const options = fitPart(pitOK, walkOK, ex, W, H, prm).slice(0, hasExit ? 6 : 1).map((c) => ({ ...c, cut: null }));
    if (opts.cuts !== false) {
      // each side of a cut: walls lined all round either way first, or not at all
      const sidePrm = { ...prm, variants: prm.variants.length > 1 ? [[], [2, 0, 1, 3], [1, 3, 2, 0]] : prm.variants };
      for (const cut of findCuts(walkOK, W, H, Math.max(PW, PD), opts.maxCuts || 2)) {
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
          const best = fitPart(pk, wk, xk, w, h, sidePrm)[0];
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
    const evals = [];
    // fill the gaps, drop pits with no way out, leave out pits standing alone; again if any were left out
    const settle = (pits) => {
      const full = fill(pits, pitOK, walkOK, W, H, prm, SPall);
      const reach = hasExit ? prune(full, walkOK, exitOK, W, H, prm) : full;
      return { full, reach, kept: lone(reach, prm) };
    };
    const id = (p) => p[0] + "," + p[1] + "," + p[2];
    for (const c of options.slice(0, hasExit ? 6 : 1)) {
      let st = settle(c.pits);
      if (st.kept.left) st = settle(st.kept);
      const ok = new Set(st.reach.map(id)), dropped = c.pits.filter((p) => !ok.has(id(p))).length;
      const score = rank(st.kept, prm);
      if (opts.debug) evals.push(`${c.tag}: ${c.pits.length}->${st.kept.length} (${dropped} no way out)=${score.toFixed(1)}`);
      if (!best || score > best.score) best = { c, kept: st.kept, dropped, score };
    }
    const walls = best.kept.filter((p) => p[3]).length;
    return {
      pits: best.kept.map(([x, y, f]) => { const [w, h] = prm.dims(f); return [x * cell, y * cell, w * cell, h * cell, f]; }),
      dir: best.c.dir, count: best.kept.length, dropped: best.dropped, checked: hasExit, walls, score: best.score,
      info: opts.debug ? evals : undefined,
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
  //   job.doors   door zones, { rect, door: [ax, ay, bx, by] } (as clear, and people get out through them);
  //               only the part reachable from the door line without crossing a wall counts
  //   job.blocks  solid rects (neither)
  //   job.ob      the level's obstacle mask { m, w, h, x0, y0, px }: 255 wall or column, 128 kept clear
  //   job.fit     fitter settings; job.grid  cells per metre (10)
  // -> { parts: [{ count, dir, m2, dropped, checked }], pits: [[x, y, w, h, part, face]],
  //      openings: [[x, y, w, h]] the clear zones kept at gaps in clicked rooms' walls }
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
    // door zones: only the floor inside the zone that can be reached from the door, so a zone doesn't
    // reach through a wall into the room next door
    for (const z of job.doors || []) {
      const r = Array.isArray(z) ? z : z.rect, seg = Array.isArray(z) ? null : z.door;
      const i0 = Math.max(0, Math.round((r[0] - gx0) * GRID)), i1 = Math.min(GW, Math.round((r[0] + r[2] - gx0) * GRID));
      const j0 = Math.max(0, Math.round((r[1] - gy0) * GRID)), j1 = Math.min(GH, Math.round((r[1] + r[3] - gy0) * GRID));
      if (i1 <= i0 || j1 <= j0) continue;
      const stack = [], seen = new Set();
      if (seg) {
        // start from the open floor along the door line, away from its ends (a room round the corner of
        // the jamb mustn't count)
        const [ax, ay, bx, by] = seg, dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1, L = Math.sqrt(L2);
        const t0 = Math.min(0.5, 0.3 / L), t1 = 1 - t0;
        for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
          const k = j * GW + i;
          if (hard[k]) continue;
          const px = gx0 + (i + 0.5) / GRID, py = gy0 + (j + 0.5) / GRID;
          const t = Math.max(t0, Math.min(t1, ((px - ax) * dx + (py - ay) * dy) / L2));
          if (Math.hypot(px - ax - t * dx, py - ay - t * dy) <= 0.35) { seen.add(k); stack.push(k); }
        }
      }
      if (!stack.length) {                                              // no door line to start from: the whole zone
        for (let j = j0; j < j1; j++) { other.fill(1, j * GW + i0, j * GW + i1); doorz.fill(1, j * GW + i0, j * GW + i1); }
        continue;
      }
      while (stack.length) {
        const k = stack.pop(), i = k % GW, j = (k - i) / GW;
        other[k] = 1; doorz[k] = 1;
        for (const [ni, nj] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]) {
          if (ni < i0 || nj < j0 || ni >= i1 || nj >= j1) continue;
          const m = nj * GW + ni;
          if (hard[m] || seen.has(m)) continue;
          seen.add(m); stack.push(m);
        }
      }
    }
    // a clicked room's outline stops short of its walls (rooms are traced on a 0.2 m grid): grow it up to
    // 0.4 m through floor that isn't wall, column or another shape
    const roomIds = new Set();
    mine.forEach((gm, k) => { if (gm.poly && gm.room !== false) roomIds.add(k + 1); });   // not freehand areas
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
    const exit = new Uint8Array(N), reach = Math.round(0.6 * GRID), gap = new Int8Array(N).fill(-1);
    const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      const k = j * GW + i;
      if (!walk[k]) continue;
      if (doorz[k]) { exit[k] = 1; continue; }
      for (let d = 0; d < 4; d++) {
        const [dx, dy] = DIRS[d], ni = i + dx, nj = j + dy;
        if (ni < 0 || nj < 0 || ni >= GW || nj >= GH || owner[nj * GW + ni]) continue;
        let open = true;
        for (let t = 1; t <= reach && open; t++) {
          const ti = i + dx * t, tj = j + dy * t;
          if (ti < 0 || tj < 0 || ti >= GW || tj >= GH || hard[tj * GW + ti]) open = false;
        }
        if (open) { exit[k] = 1; if (roomIds.has(owner[k])) gap[k] = d; break; }
      }
    }
    // A gap in a clicked room's walls that no door zone covers (a door the plans draw without a swing arc,
    // or an opening) is kept clear like a door: its width plus 1 m each side, as deep as the door setting.
    const D = Math.round(Math.max(0, job.fit && job.fit.doorClear != null ? +job.fit.doorClear : 5) * GRID), openings = [];
    if (D > 0) {
      const seen = new Uint8Array(N), M1 = GRID;
      for (let k0 = 0; k0 < N; k0++) {
        if (gap[k0] < 0 || seen[k0]) continue;
        const cells = [k0], votes = [0, 0, 0, 0];
        seen[k0] = 1;
        for (let q = 0; q < cells.length; q++) {
          const k = cells[q], i = k % GW, j = (k - i) / GW;
          votes[gap[k]]++;
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            const ni = i + di, nj = j + dj, m = nj * GW + ni;
            if (ni < 0 || nj < 0 || ni >= GW || nj >= GH || seen[m] || gap[m] < 0) continue;
            seen[m] = 1; cells.push(m);
          }
        }
        let x0 = GW, y0 = GH, x1 = -1, y1 = -1;
        for (const k of cells) { const i = k % GW, j = (k - i) / GW; x0 = Math.min(x0, i); x1 = Math.max(x1, i); y0 = Math.min(y0, j); y1 = Math.max(y1, j); }
        const d = votes.indexOf(Math.max(...votes)), across = d < 2;                // across: opening faces east or west
        if ((across ? y1 - y0 : x1 - x0) + 1 < 0.8 * GRID) continue;               // narrower than a door
        let r;                                                                      // zone [i0, j0, i1, j1)
        if (d === 0) r = [x1 + 1 - D, y0 - M1, x1 + 1, y1 + 1 + M1];
        else if (d === 1) r = [x0, y0 - M1, x0 + D, y1 + 1 + M1];
        else if (d === 2) r = [x0 - M1, y1 + 1 - D, x1 + 1 + M1, y1 + 1];
        else r = [x0 - M1, y0, x1 + 1 + M1, y0 + D];
        const [i0, j0, i1, j1] = [Math.max(0, r[0]), Math.max(0, r[1]), Math.min(GW, r[2]), Math.min(GH, r[3])];
        const stack = cells.slice(), got = new Set(cells);
        let bx0 = GW, by0 = GH, bx1 = 0, by1 = 0;
        while (stack.length) {
          const k = stack.pop(), i = k % GW, j = (k - i) / GW;
          pit[k] = 0;
          if (i < bx0) bx0 = i; if (i > bx1) bx1 = i; if (j < by0) by0 = j; if (j > by1) by1 = j;
          for (const [ni, nj] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]) {
            if (ni < i0 || nj < j0 || ni >= i1 || nj >= j1) continue;
            const m = nj * GW + ni;
            if (hard[m] || got.has(m)) continue;
            got.add(m); stack.push(m);
          }
        }
        openings.push([+(gx0 + bx0 / GRID).toFixed(2), +(gy0 + by0 / GRID).toFixed(2), +((bx1 - bx0 + 1) / GRID).toFixed(2), +((by1 - by0 + 1) / GRID).toFixed(2)]);
      }
    }
    const comps = components(walk, GW, GH, 9 * GRID * GRID).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    const out = { parts: [], pits: [], openings };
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
