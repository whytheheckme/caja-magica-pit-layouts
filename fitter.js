// Pit auto-fitter. Works on two grids over the pit area: where a pit may stand (inside the area and clear
// of walls, columns, kept-clear zones and other items) and where people may walk (clear of walls and
// columns; a kept-clear zone in front of a door is still walkable). It lays out rows of pits, single or
// back to back, with every pit facing an aisle at least `aisle` wide that no other pit stands in; the
// aisle may narrow to `pinch` where a column or pier stands in it. It tries rows running both ways and
// keeps whichever fits more.
//
//   CMFit.fit(pitOK, walkOK, W, H, cell, opts) -> { pits: [[x, y, w, h, face]] in metres from the grid origin, dir, count }
//   opts: pit (m, 3), aisle (m, 2.7), pinch (m, 2.5), crossEvery (pits in a run before a cross aisle, 0 = none)
//   face: the side the aisle is on, 0 north, 1 east, 2 south, 3 west
//
// Along a row, pits go in from the left wherever a pit and the aisle in front of it are clear
// (earliest-fit, which is optimal for equal lengths on a line). Across rows, a dynamic programme picks
// which bands hold rows so that no row blocks another's aisle.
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

  function fitRows(pitOK, walkOK, W, H, P, A, Q, cross, C) {
    const W1 = W + 1, SP = integral(pitOK, W, H), SW = integral(walkOK, W, H);
    const blocked = (S, x, y, w, h) => {
      if (x < 0 || y < 0 || x + w > W || y + h > H) return true;
      return S[(y + h) * W1 + x + w] - S[y * W1 + x + w] - S[(y + h) * W1 + x] + S[y * W1 + x] > 0;
    };
    // a row of pits at band y, facing up (aisle above) or down (aisle below): earliest-fit along x
    const rowCache = new Map();
    function row(y, up) {
      const key = y * 2 + (up ? 1 : 0);
      if (rowCache.has(key)) return rowCache.get(key);
      const xs = [], ay = up ? y - Q : y + P;   // the near `pinch` of the aisle must be walkable
      let x = 0, inRun = 0, lastEnd = -1e9;
      while (x + P <= W) {
        if (!blocked(SP, x, y, P, P) && !blocked(SW, x, ay, P, Q)) {
          if (x - lastEnd >= C) inRun = 0;
          if (cross && inRun >= cross) { x = lastEnd + C; inRun = 0; continue; }
          xs.push(x); lastEnd = x + P; inRun++; x += P;
        } else x++;
      }
      rowCache.set(key, xs);
      return xs;
    }
    // DP over bands. State: y, r = empty band above y (capped at A), need = the last row faces down and
    // still needs its aisle. Rows: "up" needs r >= A; "down" needs need = 0 and sets need.
    const R = A + 1, N = (H + 1) * R * 2;
    const best = new Int32Array(N).fill(-1), from = new Int32Array(N).fill(-1), act = new Int8Array(N);
    const id = (y, r, n) => (y * R + r) * 2 + n;
    best[id(0, 0, 0)] = 0;
    for (let y = 0; y < H; y++) {
      for (let r = 0; r <= A; r++) for (let n = 0; n < 2; n++) {
        const s = id(y, r, n), v = best[s];
        if (v < 0) continue;
        // leave this band empty
        const r2 = Math.min(A, r + 1), n2 = n && r + 1 < A ? 1 : 0, t0 = id(y + 1, r2, n2);
        if (v > best[t0]) { best[t0] = v; from[t0] = s; act[t0] = 0; }
        if (y + P > H) continue;
        if (r >= A) {                          // row facing up into the aisle above
          const c = row(y, true).length, t = id(y + P, 0, 0);
          if (c && v + c > best[t]) { best[t] = v + c; from[t] = s; act[t] = 1; }
        }
        if (!n || r >= A) {                    // row facing down; its aisle comes next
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

  function transpose(free, W, H) {
    const t = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) t[x * H + y] = free[y * W + x];
    return t;
  }

  function fit(pitOK, walkOK, W, H, cell, opts) {
    opts = opts || {};
    const P = Math.round((opts.pit || 3) / cell);
    const A = Math.ceil((opts.aisle || 2.7) / cell - 1e-6);
    const Q = Math.min(A, Math.ceil((opts.pinch || 2.5) / cell - 1e-6));
    const cross = opts.crossEvery || 0, C = Math.ceil((opts.crossAisle || opts.aisle || 2.7) / cell - 1e-6);
    const h = fitRows(pitOK, walkOK, W, H, P, A, Q, cross, C);
    const v = fitRows(transpose(pitOK, W, H), transpose(walkOK, W, H), H, W, P, A, Q, cross, C);
    const pm = P * cell, out = [];
    if (h.count >= v.count) {
      for (const rw of h.rows) for (const x of rw.xs) out.push([x * cell, rw.y * cell, pm, pm, rw.up ? 0 : 2]);
      return { pits: out, dir: "rows run east–west", count: h.count };
    }
    for (const rw of v.rows) for (const x of rw.xs) out.push([rw.y * cell, x * cell, pm, pm, rw.up ? 3 : 1]);
    return { pits: out, dir: "rows run north–south", count: v.count };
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
