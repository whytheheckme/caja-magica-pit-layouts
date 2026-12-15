// Pit auto-fitter. Works on grids over one connected part of the pit area:
//   pitOK   where a pit may stand: inside the area, clear of walls, columns, door and fire-equipment
//           clearances and other items' areas
//   walkOK  where people may walk: clear of walls and columns (clearances and other items' areas are walkable)
//   exitOK  (optional) where the area lets out: in front of a door, or an edge open to more floor
//
// Rules:
//   - Rows of 3 x 3 m pits, single or back to back. Every pit faces an aisle at least `aisle` wide that no
//     other pit stands in; beside a column the aisle may narrow to `pinch`.
//   - Cross aisles (`crossAisle` wide, default the aisle width) cut the rows every `crossEvery` pits. They sit
//     at the same places in every row, so they run straight through a stack of rows. A single row with its
//     back to a wall or the edge of the area isn't cut: there's nothing behind it to cross to. Their positions are
//     tried at 1.5 m steps and the one that costs fewest pits is kept, which tends to put them in line
//     with doors, where pits can't go anyway.
//   - With exitOK: a pit is dropped if its aisle can't be followed, at least `pinch` wide all the way, to
//     a door or an open edge of the area.
// Rows are tried running both ways; the better result is kept.
//
//   CMFit.fit(pitOK, walkOK, W, H, cell, opts, exitOK)
//     -> { pits: [[x, y, w, h, face]] in metres from the grid origin, dir, count, dropped, checked }
//   opts: pit (m, 3), aisle (m, 2.7), pinch (m, 2.5), crossEvery (pits, 0 = none), crossAisle (m),
//         dir ("ew" or "ns" to try one row direction only), debug (adds the candidates' counts as `info`)
//   face: the side the aisle is on, 0 north, 1 east, 2 south, 3 west
(function (root) {
  "use strict";

  function integral(free, W, H) {
    // S[(y)*(W+1)+x] = number of blocked cells above-left of (x, y)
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

  // Rows along x. Across rows, a dynamic programme picks which bands hold rows so that no row blocks
  // another's aisle; along a row, pits go in from the left wherever a pit and the aisle in front of it
  // are clear (earliest-fit), skipping the cross-aisle strips.
  function fitRows(SP, SW, W, H, P, A, Q, cross, C, off) {
    const W1 = W + 1;
    const blocked = (S, x, y, w, h) => {
      if (x < 0 || y < 0 || x + w > W || y + h > H) return true;
      return S[(y + h) * W1 + x + w] - S[y * W1 + x + w] - S[(y + h) * W1 + x] + S[y * W1 + x] > 0;
    };
    // a pit with its back to a wall or the edge of the area: there's nothing behind it to cross to
    const backed = (x, y, up) => {
      const by = up ? y + P : y - 1;
      if (by < 0 || by >= H) return true;
      return S_count(SW, x, by, P, 1) * 2 >= P;
    };
    const S_count = (S, x, y, w, h) => S[(y + h) * W1 + x + w] - S[y * W1 + x + w] - S[(y + h) * W1 + x] + S[y * W1 + x];
    const T = cross ? cross * P + C : 0;
    const rowCache = new Map();
    function row(y, up) {
      const key = y * 2 + (up ? 1 : 0);
      if (rowCache.has(key)) return rowCache.get(key);
      const xs = [], ay = up ? y - Q : y + P;   // the near `pinch` of the aisle must be walkable
      let x = 0;
      while (x + P <= W) {
        if (!blocked(SP, x, y, P, P) && !blocked(SW, x, ay, P, Q)) {
          if (T) {
            const pos = (((x - off) % T) + T) % T;
            if (pos > (cross - 1) * P && !backed(x, y, up)) { x++; continue; }   // would reach into a cross aisle
          }
          xs.push(x); x += P;
        } else x++;
      }
      rowCache.set(key, xs);
      return xs;
    }
    // State: y, r = empty band above y (capped at A), need = the last row faces down and still needs its
    // aisle. Rows: "up" needs r >= A; "down" needs need = 0 and sets need.
    const R = A + 1, N = (H + 1) * R * 2;
    const best = new Int32Array(N).fill(-1), from = new Int32Array(N).fill(-1), act = new Int8Array(N);
    const id = (y, r, n) => (y * R + r) * 2 + n;
    best[id(0, 0, 0)] = 0;
    for (let y = 0; y < H; y++) {
      for (let r = 0; r <= A; r++) for (let n = 0; n < 2; n++) {
        const s = id(y, r, n), v = best[s];
        if (v < 0) continue;
        const r2 = Math.min(A, r + 1), n2 = n && r + 1 < A ? 1 : 0, t0 = id(y + 1, r2, n2);
        if (v > best[t0]) { best[t0] = v; from[t0] = s; act[t0] = 0; }
        if (y + P > H) continue;
        if (r >= A) {
          const c = row(y, true).length, t = id(y + P, 0, 0);
          if (c && v + c > best[t]) { best[t] = v + c; from[t] = s; act[t] = 1; }
        }
        if (!n || r >= A) {
          const c = row(y, false).length, t = id(y + P, 0, 1);
          if (c && v + c > best[t]) { best[t] = v + c; from[t] = s; act[t] = 2; }
        }
      }
    }
    let end = -1, top = -1;
    for (let r = 0; r <= A; r++) for (let n = 0; n < 2; n++) {
      const s = id(H, r, n);
      if (best[s] > top) { top = best[s]; end = s; }
    }
    const rows = [];
    for (let s = end; s >= 0 && from[s] >= 0; s = from[s]) {
      if (act[s] === 1 || act[s] === 2) {
        const y = Math.floor(from[s] / 2 / R);
        rows.push({ y, up: act[s] === 1, xs: row(y, act[s] === 1) });
      }
    }
    rows.reverse();
    return { count: Math.max(0, top), rows };
  }

  function transpose(m, W, H) {
    const t = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) t[x * H + y] = m[y * W + x];
    return t;
  }

  // Drop pits whose aisle doesn't connect, at least Q wide, to an exit. pits: [x, y, face] in cells.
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

  function fit(pitOK, walkOK, W, H, cell, opts, exitOK) {
    opts = opts || {};
    const P = Math.round((opts.pit || 3) / cell);
    const A = Math.ceil((opts.aisle || 2.7) / cell - 1e-6);
    const Q = Math.min(A, Math.ceil((opts.pinch || 2.5) / cell - 1e-6));
    const cross = Math.max(0, Math.round(opts.crossEvery || 0));
    const C = Math.ceil((opts.crossAisle || opts.aisle || 2.7) / cell - 1e-6);
    const T = cross ? cross * P + C : 0, step = Math.max(1, Math.round(P / 2));
    const ways = [
      { tr: false, W, H, SP: integral(pitOK, W, H), SW: integral(walkOK, W, H) },
      { tr: true, W: H, H: W, SP: integral(transpose(pitOK, W, H), H, W), SW: integral(transpose(walkOK, W, H), H, W) },
    ];
    const cands = [];
    for (const w of ways) {
      if ((opts.dir === "ew" && w.tr) || (opts.dir === "ns" && !w.tr)) continue;
      for (let off = 0; off < (T || 1); off += step) {
        const r = fitRows(w.SP, w.SW, w.W, w.H, P, A, Q, cross, C, off);
        cands.push({ tr: w.tr, r });
      }
    }
    cands.sort((a, b) => b.r.count - a.r.count);
    const toPits = (c) => {
      const out = [];
      for (const rw of c.r.rows) for (const x of rw.xs) {
        if (!c.tr) out.push([x, rw.y, rw.up ? 0 : 2]);
        else out.push([rw.y, x, rw.up ? 3 : 1]);
      }
      return out;
    };
    let hasExit = false;
    if (exitOK) for (let k = 0; k < W * H && !hasExit; k++) if (exitOK[k] && walkOK[k]) hasExit = true;
    let best = null;
    const info = opts.debug ? cands.map((c) => (c.tr ? "NS" : "EW") + ":" + c.r.count).slice(0, 12) : undefined;
    for (const c of cands.slice(0, hasExit ? 6 : 1)) {
      const all = toPits(c), kept = hasExit ? prune(all, walkOK, exitOK, W, H, P, Q) : all;
      if (!best || kept.length > best.kept.length) best = { c, kept, raw: all.length };
    }
    const pm = P * cell;
    return {
      pits: best.kept.map(([x, y, f]) => [x * cell, y * cell, pm, pm, f]),
      dir: best.c.tr ? "rows run north–south" : "rows run east–west",
      count: best.kept.length, dropped: best.raw - best.kept.length, checked: hasExit, info,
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

  const api = { fit, components };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CMFit = api;
})(typeof window !== "undefined" ? window : this);
