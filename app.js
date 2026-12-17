// Caja Mágica pit layout viewer and editor. No build step. Data: data/levels.js (plans), data/layouts.js
// (published layouts and Level -2's measured kept-clear zones), data/rooms.js (room outlines and obstacle
// masks), fitter.js (pit fitter).
// Layout data is in each level's own metres. Every level also has an offset (ox, oy) into one shared
// frame (Level -2 metres), so the panels of "All levels" show the same spot of the building at one scale.
// Drafts are made here and kept in this browser (localStorage); share links carry a whole draft in the URL.
(() => {
  "use strict";
  const CM = window.CM || {};
  const LEVELS = CM.levels || [];
  const PUBLISHED = CM.layouts || [];
  const ROOMS = CM.rooms || {};
  const FIXED = CM.fixed || {};
  const NS = "http://www.w3.org/2000/svg";
  const $ = (s) => document.querySelector(s);
  const svgEl = (tag, attrs, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmt = (n) => Math.round(n).toLocaleString("en-GB");

  const stage = $("#stage"), panelsBox = $("#panels"), tip = $("#tip");
  // view: centre (cx, cy) in the shared frame and scale s in px per metre, the same for every panel
  const state = {
    layout: null, mode: "all", panels: [], box: [0, 0, 1, 1], view: { cx: 0, cy: 0, s: 1 }, touched: false,
    tool: "room", active: "pits", shared: null,
  };
  const levelById = (id) => LEVELS.find((l) => l.id === id);
  const offset = (lv) => [lv.ox || 0, lv.oy || 0];

  // ====================================================================================================
  // Drafts
  // ====================================================================================================
  const STORE = "cm-pit-drafts-v1";
  // a starting list for FGC; every draft has its own copy to rename, recolour, add to or trim
  const DEFAULT_ITEMS = [
    ["pits", "Pits", "#1c4d99"],
    ["field", "Competition field", "#c8102e"],
    ["practice", "Practice fields", "#e8710a"],
    ["queue", "Queueing", "#8e24aa"],
    ["inspect", "Robot inspection", "#00897b"],
    ["pitadmin", "Pit admin & help desk", "#6d4c41"],
    ["parts", "Spare parts & machine shop", "#f9a825"],
    ["checkin", "Team check-in", "#2e7d32"],
    ["volunteer", "Volunteer HQ", "#d81b60"],
    ["crates", "Crate & shipping storage", "#546e7a"],
    ["dining", "Catering & team dining", "#7cb342"],
    ["medical", "First aid", "#00acc1"],
    ["judges", "Judges & referees", "#9e9d24"],
    ["media", "Media & broadcast", "#283593"],
    ["storage", "General storage", "#a1887f"],
    ["clear", "Keep clear", "#757575"],
  ];
  // How an item goes on the plan: rooms clicked (open areas can still be drawn), areas drawn (rectangle or
  // freehand pen), stands placed as markers, or competition fields placed as a 7 x 7 m box inside a
  // 10 x 10 m safe space.
  const KINDS = { select: "Rooms", draw: "Drawn area", point: "Stand", field: "Field" };
  const KIND_TOOLS = { select: ["room", "rect", "pen"], draw: ["rect", "pen"], point: ["point"], field: ["field"] };
  const DEFAULT_KIND = { pits: "select", field: "field", practice: "field", queue: "draw", inspect: "draw", pitadmin: "point",
    parts: "select", checkin: "point", volunteer: "select", crates: "select", dining: "select", medical: "point",
    judges: "select", media: "select", storage: "select", clear: "draw" };
  const kindOf = (it) => (!it ? "select" : it.id === "pits" ? "select" : KINDS[it.kind] ? it.kind : DEFAULT_KIND[it.id] || "select");
  const FIELD = 7, SAFE = 10, STAND = 2.5;   // m
  const FIT_DEFAULTS = { aisle: 2.7, pinch: 2.5, crossEvery: 8, doorClear: 5, pitW: 3, pitD: 3 };
  // rules 2 (Dec 2026): door clearances, aligned cross aisles every 8 pits, aisles must reach a door or open edge.
  // Drafts saved under the first rules (no cross aisles by default) are moved onto these.
  const RULES = 2;
  function migrate(d) {
    for (const it of d.items || []) if (!KINDS[it.kind]) it.kind = kindOf(it);
    // settings added later (pit size) take their defaults
    for (const [k, v] of Object.entries(FIT_DEFAULTS)) if (d.fit && !Number.isFinite(+d.fit[k])) d.fit[k] = v;
    if (d.rules === RULES) return d;
    d.fit = { ...FIT_DEFAULTS, ...(d.fit || {}) };
    if (!+d.fit.crossEvery) d.fit.crossEvery = FIT_DEFAULTS.crossEvery;
    if (!Number.isFinite(+d.fit.doorClear)) d.fit.doorClear = FIT_DEFAULTS.doorClear;
    d.rules = RULES;
    delete d.lastTotal;
    return d;
  }
  const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  function newDraft(name) {
    const now = new Date().toISOString();
    return {
      v: 1, id: uid("d"), name: name || "Untitled layout", created: now, updated: now, needed: 188, rules: RULES,
      fit: { ...FIT_DEFAULTS }, items: DEFAULT_ITEMS.map(([id, nm, color]) => ({ id, name: nm, color, kind: DEFAULT_KIND[id] || "select" })), shapes: [],
    };
  }
  function cleanDraft(d) {
    // accept a draft from a file or link, keeping only what the editor uses
    const out = newDraft(String(d.name || "Imported layout").slice(0, 120));
    if (Number.isFinite(+d.needed) && +d.needed > 0) out.needed = Math.round(+d.needed);
    for (const k of Object.keys(FIT_DEFAULTS)) if (d.fit && d.fit[k] != null && Number.isFinite(+d.fit[k])) out.fit[k] = +d.fit[k];
    if (d.rules !== RULES && !+(d.fit || {}).crossEvery) out.fit.crossEvery = FIT_DEFAULTS.crossEvery;
    if (Array.isArray(d.items) && d.items.length) {
      out.items = d.items.filter((i) => i && i.id && i.name).map((i) => ({
        id: String(i.id).slice(0, 40), name: String(i.name).slice(0, 80),
        color: /^#[0-9a-f]{6}$/i.test(i.color) ? i.color : "#777777", ...(i.hidden ? { hidden: true } : {}),
      }));
      d.items.forEach((i, n) => { const o = out.items.find((x) => x.id === String(i && i.id).slice(0, 40)); if (o) o.kind = kindOf({ id: o.id, kind: i.kind }); });
      if (!out.items.some((i) => i.id === "pits")) out.items.unshift({ id: "pits", name: "Pits", color: "#1c4d99", kind: "select" });
    }
    const ids = new Set(out.items.map((i) => i.id));
    const okShape = (s) => s && ids.has(s.item) && levelById(s.level) && (
      s.type === "room" || s.type === "point" || s.type === "field" ? [s.x, s.y].map(Number).every(Number.isFinite)
        : s.type === "rect" ? [s.x, s.y, s.w, s.h].map(Number).every(Number.isFinite) && +s.w > 0 && +s.h > 0
          : s.type === "poly" ? Array.isArray(s.pts) && s.pts.length >= 6 && s.pts.length % 2 === 0 && s.pts.map(Number).every(Number.isFinite)
            : false);
    out.shapes = (Array.isArray(d.shapes) ? d.shapes : []).filter(okShape)
      .map((s) => ({ id: uid("s"), item: s.item, level: s.level, type: s.type,
        ...(s.type === "poly" ? { pts: s.pts.map(Number) } : { x: +s.x, y: +s.y }),
        ...(s.type === "rect" ? { w: +s.w, h: +s.h } : {}) }));
    return out;
  }
  function loadDrafts() {
    try { return (JSON.parse(localStorage.getItem(STORE)) || []).filter((d) => d && d.id && Array.isArray(d.shapes)).map(migrate); }
    catch (e) { return []; }
  }
  let drafts = loadDrafts();
  function saveDrafts() {
    try { localStorage.setItem(STORE, JSON.stringify(drafts)); }
    catch (e) { toast("This browser wouldn't save the draft: " + e.message); }
  }
  const isDraft = (lay) => !!(lay && lay.shapes);
  const editable = () => isDraft(state.layout) && !state.layout.readOnly;
  const findLayout = (id) => PUBLISHED.find((l) => l.id === id) || drafts.find((d) => d.id === id)
    || (state.shared && state.shared.id === id ? state.shared : null);

  // ---------- undo ----------
  const history = new Map();          // draft id -> earlier states (JSON)
  function mutate(fn, opts) {
    const d = state.layout;
    if (!editable()) return;
    const h = history.get(d.id) || []; h.push(JSON.stringify(d)); if (h.length > 100) h.shift();
    history.set(d.id, h);
    fn(d);
    d.updated = new Date().toISOString();
    saveDrafts();
    afterChange(opts);
  }
  function undo() {
    const d = state.layout, h = editable() && history.get(d.id);
    if (!h || !h.length) { toast("Nothing to undo."); return; }
    const prev = JSON.parse(h.pop());
    for (const k of Object.keys(d)) delete d[k];
    Object.assign(d, prev);
    saveDrafts();
    afterChange({ full: true });
  }
  function afterChange(opts) {
    opts = opts || {};
    renderList();
    if (opts.full !== false) renderDetail(); else updateItemsMeta();
    updateBrush();
    renderTabs();
    drawAll();
    scheduleFit();
  }

  // ====================================================================================================
  // Rooms and shapes
  // ====================================================================================================
  const roomIdx = {};
  function roomsOf(lid) {
    if (roomIdx[lid]) return roomIdx[lid];
    const R = ROOMS[lid];
    return (roomIdx[lid] = !R ? [] : R.rooms.map(([id, area, cx, cy, pts]) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]); y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]);
      }
      return { id, area, cx, cy, pts, bb: [x0, y0, x1, y1] };
    }));
  }
  function inPoly(pts, x, y) {
    let inside = false;
    for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
      const xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function roomAt(lid, x, y) {
    let best = null;
    for (const r of roomsOf(lid)) {
      if (x < r.bb[0] || x > r.bb[2] || y < r.bb[1] || y > r.bb[3]) continue;
      if (inPoly(r.pts, x, y) && (!best || r.area < best.area)) best = r;
    }
    return best;
  }
  const geomCache = new Map();
  function geom(s) {
    if (s.type === "rect") return { rect: [s.x, s.y, s.w, s.h], bb: [s.x, s.y, s.x + s.w, s.y + s.h], area: s.w * s.h, cx: s.x + s.w / 2, cy: s.y + s.h / 2 };
    if (s.type === "point") {
      const h = STAND / 2;
      return { point: true, rect: [s.x - h, s.y - h, STAND, STAND], bb: [s.x - h, s.y - h, s.x + h, s.y + h], area: STAND * STAND, cx: s.x, cy: s.y };
    }
    if (s.type === "field") {
      const o = SAFE / 2, i = FIELD / 2;
      return { field: true, rect: [s.x - o, s.y - o, SAFE, SAFE], inner: [s.x - i, s.y - i, FIELD, FIELD],
        bb: [s.x - o, s.y - o, s.x + o, s.y + o], area: FIELD * FIELD, cx: s.x, cy: s.y };
    }
    if (s.type === "poly") {
      const key = "p:" + s.pts.join(",");
      if (!geomCache.has(key)) {
        const P = s.pts;
        let a = 0, cx = 0, cy = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) {
          const c = P[j] * P[i + 1] - P[i] * P[j + 1];
          a += c; cx += (P[j] + P[i]) * c; cy += (P[j + 1] + P[i + 1]) * c;
          x0 = Math.min(x0, P[i]); x1 = Math.max(x1, P[i]); y0 = Math.min(y0, P[i + 1]); y1 = Math.max(y1, P[i + 1]);
        }
        a /= 2;
        geomCache.set(key, { poly: P, drawn: true, bb: [x0, y0, x1, y1], area: Math.abs(a),
          cx: a ? cx / (6 * a) : (x0 + x1) / 2, cy: a ? cy / (6 * a) : (y0 + y1) / 2 });
      }
      return geomCache.get(key);
    }
    const key = s.level + ":" + s.x + ":" + s.y;
    if (!geomCache.has(key)) {
      const r = roomAt(s.level, s.x, s.y);
      geomCache.set(key, r ? { poly: r.pts, bb: r.bb, area: r.area, cx: r.cx, cy: r.cy, room: r.id } : null);
    }
    return geomCache.get(key);
  }
  const isMark = (s) => s.type === "point" || s.type === "field";
  // An item's fields are numbered by where they are, not the order they were placed: level by level (in
  // the order of the level tabs), then row by row from the top, left to right within a row. A field joins
  // the row above if its centre is within half a safe space (5 m) of that row's first field.
  const levelOrder = (id) => LEVELS.findIndex((l) => l.id === id);
  function fieldNumbers(lay) {
    const out = new Map(), byItem = new Map();
    for (const s of lay.shapes || []) if (s.type === "field") { if (!byItem.has(s.item)) byItem.set(s.item, []); byItem.get(s.item).push(s); }
    for (const list of byItem.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) => levelOrder(a.level) - levelOrder(b.level) || a.y - b.y);
      const rows = [];
      for (const f of list) {
        const r = rows[rows.length - 1];
        if (r && r[0].level === f.level && f.y - r[0].y <= SAFE / 2) r.push(f); else rows.push([f]);
      }
      let n = 0;
      for (const r of rows) for (const f of r.sort((a, b) => a.x - b.x)) out.set(f.id, ++n);
    }
    return out;
  }
  function inGeom(g, x, y) {
    if (!g || x < g.bb[0] || x > g.bb[2] || y < g.bb[1] || y > g.bb[3]) return false;
    return g.rect ? true : inPoly(g.poly, x, y);
  }
  const itemOf = (d, id) => d.items.find((i) => i.id === id);
  // the topmost area (marks = false) or stand or field (marks = true) under a point
  function shapeAt(d, lid, x, y, marks) {
    for (let i = d.shapes.length - 1; i >= 0; i--) {
      const s = d.shapes[i], it = itemOf(d, s.item);
      if (s.level === lid && it && !it.hidden && isMark(s) === !!marks && inGeom(geom(s), x, y)) return s;
    }
    return null;
  }

  // ====================================================================================================
  // Pit fitting for drafts
  // ====================================================================================================
  const GRID = 10;                       // fitter cells per metre (0.1 m)
  const maskCache = {};
  function obstacleMask(lid) {
    if (!maskCache[lid]) maskCache[lid] = new Promise((res) => {
      const R = ROOMS[lid];
      if (!R) { res(null); return; }
      const im = new Image();
      im.onload = () => {
        const c = document.createElement("canvas"); c.width = R.w; c.height = R.h;
        const g = c.getContext("2d"); g.drawImage(im, 0, 0);
        const px = g.getImageData(0, 0, R.w, R.h).data, m = new Uint8Array(R.w * R.h);
        for (let i = 0; i < m.length; i++) m[i] = px[i * 4];
        res({ px: R.px, x0: R.x0, y0: R.y0, w: R.w, h: R.h, m });
      };
      im.onerror = () => res(null);
      im.src = R.obstacles;
    });
    return maskCache[lid];
  }
  const fits = new Map();                // draft id -> { key, result }
  const fitKey = (d) => JSON.stringify([d.shapes.map((s) => [s.item === "pits", s.level, s.type, s.x, s.y, s.w, s.h, s.pts]), d.fit]);

  // the clear zone in front of a door: its width plus 1 m each side (at least an aisle wide), as deep as
  // the doorClear setting on both sides of the wall, and at least 1 m past the door swing
  const zoneCache = new Map();
  function doorZones(lid, fit) {
    const D = Math.max(0, +fit.doorClear || 0), A = +fit.aisle || 2.7, key = lid + ":" + D + ":" + A;
    if (zoneCache.has(key)) return zoneCache.get(key);
    const out = [];
    for (const [ax, ay, bx, by, r] of (ROOMS[lid] || {}).doors || []) {
      const L = Math.hypot(bx - ax, by - ay);
      if (L < 0.3) continue;
      const u = [(bx - ax) / L, (by - ay) / L], n = [-u[1], u[0]];
      const m = Math.max(1, (A - L) / 2), dep = Math.max(D, r ? r + 1 : 0);
      if (!dep) continue;
      const xs = [], ys = [];
      for (const [px, py] of [[ax - m * u[0], ay - m * u[1]], [bx + m * u[0], by + m * u[1]]]) {
        for (const sgn of [1, -1]) { xs.push(px + sgn * dep * n[0]); ys.push(py + sgn * dep * n[1]); }
      }
      const x0 = Math.min(...xs), y0 = Math.min(...ys);
      out.push({ kind: "door", rect: [+x0.toFixed(2), +y0.toFixed(2), +(Math.max(...xs) - x0).toFixed(2), +(Math.max(...ys) - y0).toFixed(2)],
        door: [ax, ay, bx, by] });
    }
    zoneCache.set(key, out);
    return out;
  }
  const measuredClear = (lid) => ((FIXED[lid] || {}).keepClear || []).filter((k) => k.kind !== "door" && k.kind !== "opening");

  // The fitter (fitter.js) runs in a worker where the browser allows one (not from a file:// page), so the
  // page stays responsive while it works; otherwise it runs here.
  const FIT_SRC = (document.querySelector('script[src*="fitter.js"]') || {}).src;
  let worker = null, jobSeq = 0;
  const pending = new Map();
  function fitJob(job) {
    if (worker === null) {
      try {
        worker = new Worker(FIT_SRC);
        worker.onmessage = (e) => {
          const p = pending.get(e.data.id);
          if (!p) return;
          pending.delete(e.data.id);
          if (e.data.error) p.reject(new Error(e.data.error)); else p.resolve(e.data.result);
        };
        worker.onerror = (e) => {
          if (e.preventDefault) e.preventDefault();
          worker.terminate(); worker = false;
          for (const p of pending.values()) { try { p.resolve(CMFit.fitLevel(p.job)); } catch (err) { p.reject(err); } }
          pending.clear();
        };
      } catch (e) { worker = false; }
    }
    if (!worker) return Promise.resolve().then(() => CMFit.fitLevel(job));
    return new Promise((resolve, reject) => {
      const id = ++jobSeq;
      pending.set(id, { resolve, reject, job });
      worker.postMessage({ id, job });
    });
  }
  const shapeOf = (g) => (g.rect ? { rect: g.rect } : { poly: g.poly, bb: g.bb, room: !g.drawn });

  async function computeFit(d) {
    const res = { total: 0, byLevel: {}, openings: {}, parts: [], area: 0 };
    let n = 1;
    for (const lv of LEVELS) {
      const mine = d.shapes.filter((s) => s.item === "pits" && s.level === lv.id).map(geom).filter(Boolean);
      if (!mine.length) continue;
      const ob = await obstacleMask(lv.id);
      const job = {
        grid: GRID, fit: d.fit, ob, shapes: mine.map(shapeOf),
        others: d.shapes.filter((s) => s.item !== "pits" && s.level === lv.id).map(geom).filter(Boolean).map(shapeOf),
        clear: measuredClear(lv.id).map((k) => k.rect),
        doors: doorZones(lv.id, d.fit).map((z) => ({ rect: z.rect, door: z.door })),
        // a field's 7 x 7 m box is solid; its safe space, like other items' areas, takes no pits
        blocks: [...((FIXED[lv.id] || {}).blocks || []).map((b) => b.rect),
          ...d.shapes.filter((s) => s.level === lv.id && s.type === "field").map((s) => geom(s).inner)],
      };
      const out = await fitJob(job);
      const pits = [];
      let named = 0;
      out.parts.forEach((p, pi) => {
        const ai = res.parts.length;
        res.parts.push({ name: p.count ? `${lv.name} · area ${++named}` : `${lv.name} · small part`, level: lv.id, count: p.count,
          first: n, last: n + p.count - 1, dir: p.dir, m2: p.m2, dropped: p.dropped, checked: p.checked });
        res.area += p.m2;
        for (const [x, y, w, h, part] of out.pits) if (part === pi) pits.push([n++, x, y, w, h, ai]);
      });
      res.byLevel[lv.id] = pits;
      res.openings[lv.id] = out.openings || [];
      res.total += pits.length;
    }
    return res;
  }
  let fitTimer = null, fitRunning = false;
  function scheduleFit() {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(runFit, 120);
  }
  async function runFit() {
    const d = state.layout;
    if (!isDraft(d)) return;
    const key = fitKey(d), cur = fits.get(d.id);
    if (cur && cur.key === key) return;
    if (fitRunning) { scheduleFit(); return; }
    fitRunning = true; setFitting(true);
    try {
      const result = await computeFit(d);
      fits.set(d.id, { key, result });
      if (!d.readOnly && d.lastTotal !== result.total) { d.lastTotal = result.total; saveDrafts(); }
    } catch (e) {
      console.error(e);
      toast("The pit fitter stopped: " + e.message);
    }
    fitRunning = false; setFitting(false);
    if (state.layout === d) {
      if (fitKey(d) !== key) { scheduleFit(); }
      renderTabs(); drawAll(); updateFitSummary(); renderList();
    }
  }
  const fitOf = (d) => { const f = fits.get(d.id); return f ? f.result : null; };
  function setFitting(on) { const el = $("#fitStatus"); if (el) el.hidden = !on; }

  // ====================================================================================================
  // Layout data as the plan needs it
  // ====================================================================================================
  function levelData(lay, lid) {
    if (!isDraft(lay)) return lay.levels[lid] || {};
    const f = fitOf(lay), fx = FIXED[lid] || {};
    const gaps = f && f.openings ? (f.openings[lid] || []).map((rect) => ({ kind: "opening", rect })) : [];
    return { pits: f ? f.byLevel[lid] || [] : [], keepClear: [...doorZones(lid, lay.fit), ...gaps, ...measuredClear(lid)], blocks: fx.blocks || [],
      shapes: lay.shapes.filter((s) => s.level === lid) };
  }
  const pitsOn = (lay, lid) => (levelData(lay, lid).pits || []).length;
  function totals(lay) {
    if (!isDraft(lay)) return { total: lay.total, needed: lay.needed, areas: lay.areas };
    const f = fitOf(lay), has = lay.shapes.some((s) => s.item === "pits");
    return { total: f ? f.total : has ? lay.lastTotal || 0 : 0, needed: lay.needed, areas: f ? f.parts : [],
      pending: !f && has && lay.lastTotal == null };
  }
  const status = (t) => {
    const d = t.total - t.needed;
    return d >= 0 ? { text: d === 0 ? "exactly enough" : `${d} spare`, cls: "st-ok" } : { text: `${-d} short`, cls: "st-short" };
  };

  // ====================================================================================================
  // Sidebar: layout list, details, editor
  // ====================================================================================================
  function layButton(lay, code) {
    const t = totals(lay), st = status(t), nm = lay.name || "Untitled layout";
    const sub = isDraft(lay) ? (lay.shapes.some((s) => s.item === "pits") ? "" : "No pit areas yet") : lay.subtitle || "";
    // a saved draft's pencil is a separate button that renames it
    const ren = code === "✎";
    return `<li${ren ? ` class="ren-row"` : ""}>${ren ? `<button type="button" class="ren" data-ren="${esc(lay.id)}" title="Rename" aria-label="Rename ${esc(nm)}">✎</button>` : ""}<button type="button" class="lay${isDraft(lay) ? " draft" : ""}" data-id="${esc(lay.id)}">
        <span class="code">${ren ? "" : esc(code)}</span><span class="nm">${esc(nm)}</span>
        <span class="tot">${t.total}</span>
        <span class="sub"><span>${esc(sub)}</span><span class="${st.cls}">${t.pending ? "…" : st.text}</span></span>
      </button></li>`;
  }
  function renderList() {
    const box = $("#listSection"), sel = $("#layoutSelect");
    let html = `<h2>Layouts</h2><ol>${PUBLISHED.map((l) => layButton(l, l.code)).join("")}</ol>`;
    if (state.shared) html += `<h2 class="sub-h">Opened from a link</h2><ol>${layButton(state.shared, "↗")}</ol>`;
    html += `<h2 class="sub-h">Your drafts <span>saved in this browser</span></h2>`;
    html += drafts.length ? `<ol>${drafts.map((d) => layButton(d, "✎")).join("")}</ol>` : `<p class="meta">None yet.</p>`;
    html += `<div class="list-actions"><button type="button" class="btn" data-act="new">New layout</button>
      <button type="button" class="btn plain" data-act="import">Import file</button></div>`;
    box.innerHTML = html;
    box.querySelectorAll(".lay").forEach((b) => b.setAttribute("aria-current", String(state.layout && b.dataset.id === state.layout.id)));
    const opt = (l, code) => `<option value="${esc(l.id)}">${esc(code ? code + ". " : "")}${esc(l.name)} (${totals(l).total})</option>`;
    sel.innerHTML = `<optgroup label="Layouts">${PUBLISHED.map((l) => opt(l, l.code)).join("")}</optgroup>`
      + (state.shared ? `<optgroup label="From a link">${opt(state.shared, "")}</optgroup>` : "")
      + (drafts.length ? `<optgroup label="Your drafts">${drafts.map((d) => opt(d, "")).join("")}</optgroup>` : "")
      + `<option value="__new">+ New layout</option>`;
    if (state.layout) sel.value = state.layout.id;
  }
  // open the draft if needed and put the cursor in its name, all selected
  function startRename(id) {
    if (!state.layout || state.layout.id !== id) go(id, state.mode);
    const inp = $("#edName");
    if (!inp || inp.readOnly) return;
    inp.focus(); inp.select();
    inp.scrollIntoView({ block: "nearest" });
  }
  $("#listSection").addEventListener("click", (e) => {
    const r = e.target.closest(".ren");
    if (r) { startRename(r.dataset.ren); return; }
    const b = e.target.closest(".lay");
    if (b) { go(b.dataset.id, state.mode); return; }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    if (a.dataset.act === "new") createDraft(newDraft());
    if (a.dataset.act === "import") $("#importFile").click();
  });
  $("#layoutSelect").addEventListener("change", (e) => {
    if (e.target.value === "__new") createDraft(newDraft()); else go(e.target.value, state.mode);
  });

  function createDraft(d, msg) {
    drafts.unshift(d); saveDrafts();
    state.active = "pits";
    go(d.id, state.mode);
    if (msg) toast(msg);
  }

  function renderDetail() {
    const lay = state.layout;
    document.querySelectorAll(".lay").forEach((b) => b.setAttribute("aria-current", String(b.dataset.id === lay.id)));
    if (isDraft(lay)) { renderEditor(); return; }
    const t = totals(lay), st = status(t);
    const rows = lay.areas.map((a) => `<tr><td>${esc(a.name)}</td><td>${esc(levelById(a.level)?.name || a.level)}</td>
        <td class="n">${a.count}</td><td class="n">#${a.first}–${a.last}</td></tr>`).join("");
    const dashed = lay.spareIfDashed ? `<p class="meta">Dashed pits on the plan: ${lay.spareIfDashed} more places, only if the conditions in the notes are met.</p>` : "";
    const notes = (lay.notes || []).map(([k, tx]) => `<li class="${esc(k)}">${esc(tx)}</li>`).join("");
    const pdf = lay.pdf ? `<p class="links"><a href="${encodeURI(lay.pdf.href)}" target="_blank" rel="noopener">${esc(lay.pdf.label)}</a></p>` : "";
    $("#detail").innerHTML = `
      <h2>Layout ${esc(lay.code)}</h2>
      <h1>${esc(lay.name)}</h1>
      <p class="subtitle">${esc(lay.subtitle || "")}</p>
      <div class="figs">
        <div><b>${t.total}</b><span>pits placed</span></div>
        <div><b>${t.needed}</b><span>needed</span></div>
        <div><b class="${st.cls}">${Math.abs(t.total - t.needed)}</b><span>${t.total >= t.needed ? "spare" : "short"}</span></div>
      </div>
      <p>${esc(lay.summary || "")}</p>
      <table><thead><tr><th>Area</th><th>Level</th><th class="n">Pits</th><th class="n">Numbers</th></tr></thead>
        <tbody>${rows}</tbody><tfoot><tr><td colspan="2">Total</td><td class="n">${t.total}</td><td></td></tr></tfoot></table>
      ${dashed}
      <h2>Notes</h2><ul class="notes">${notes}</ul>
      ${pdf}
      <p><button type="button" class="btn" id="copyPub">Edit a copy</button></p>
      <p class="meta">Makes a draft in this browser with this layout's pit areas, for you to change. The pit fitter
        lays the pits out again, so the count can differ from the hand-placed one.</p>
      <p class="meta">3 × 3 m pits drawn to scale on the venue's IMPLANTACIÓN plans${lay.date ? ` · updated ${esc(lay.date)}` : ""}.</p>`;
    $("#copyPub").addEventListener("click", () => copyPublished(lay));
    document.title = `${lay.code}. ${lay.name} · Caja Mágica pit layouts`;
  }
  function copyPublished(lay) {
    const d = newDraft(`${lay.name} (copy)`);
    for (const lid of Object.keys(lay.levels)) {
      for (const z of lay.levels[lid].zones || []) {
        d.shapes.push({ id: uid("s"), item: "pits", level: lid, type: "rect", x: z.rect[0], y: z.rect[1], w: z.rect[2], h: z.rect[3] });
      }
    }
    createDraft(d, `Draft made from layout ${lay.code}. Its pit areas are assigned to Pits.`);
  }

  // ---------- editor sidebar ----------
  function itemStats(d, it) {
    const mine = d.shapes.filter((s) => s.item === it.id), areas = mine.filter((s) => !isMark(s));
    const area = areas.reduce((a, s) => a + ((geom(s) || {}).area || 0), 0);
    const used = [...new Set(mine.map((s) => s.level))].sort((a, b) => levelOrder(a) - levelOrder(b));
    const short = (l) => levelById(l)?.name.replace("Level ", "L");
    // on more than one level, say how many are on each
    const lv = used.length > 1 ? used.map((l) => `${short(l)} ×${mine.filter((s) => s.level === l).length}`).join(", ") : used.map(short).join("");
    return { n: mine.length, areas: areas.length, area, stands: mine.filter((s) => s.type === "point").length,
      fields: mine.filter((s) => s.type === "field").length, lv };
  }
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const EYE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>`;
  function itemRow(d, it) {
    const st = itemStats(d, it), done = st.n > 0, kind = kindOf(it);
    const bits = [st.areas ? `${plural(st.areas, "area")} · ${fmt(st.area)} m²` : "", st.stands ? plural(st.stands, "stand") : "",
      st.fields ? plural(st.fields, "field") : ""].filter(Boolean);
    const meta = done ? `${bits.join(" · ")} · ${esc(st.lv)}` : kind === "point" || kind === "field" ? "not placed" : "not assigned";
    const kindCtl = it.id === "pits" || state.layout.readOnly ? `<span class="kind-t">${KINDS[kind]}</span>`
      : `<select class="kind" aria-label="How ${esc(it.name)} goes on the plan">${Object.entries(KINDS).map(([k, v]) =>
        `<option value="${k}"${k === kind ? " selected" : ""}>${v}</option>`).join("")}</select>`;
    return `<li class="item${it.id === state.active ? " active" : ""}${done ? " done" : ""}${it.hidden ? " off" : ""}" data-id="${esc(it.id)}" style="--c:${esc(it.color)}">
      <span class="chk" aria-label="${done ? "assigned" : "not assigned"}">${done ? "✓" : ""}</span>
      <label class="sw" title="Colour"><input type="color" value="${esc(it.color)}" aria-label="Colour for ${esc(it.name)}"></label>
      <span class="body"><input class="nm" value="${esc(it.name)}" aria-label="Item name" ${state.layout.readOnly ? "readonly" : ""}>
        <span class="meta">${kindCtl} · ${meta}</span></span>
      <button type="button" class="eye" aria-pressed="${!it.hidden}" title="${it.hidden ? "Show" : "Hide"} on the plan">${EYE}</button>
      ${it.id === "pits" || state.layout.readOnly ? "" : `<button type="button" class="del" title="Remove this item">×</button>`}
    </li>`;
  }
  function renderEditor() {
    const d = state.layout, ro = d.readOnly;
    const assigned = d.items.filter((it) => d.shapes.some((s) => s.item === it.id)).length;
    const cross = [0, 6, 8, 10, 12, 15, 20].map((v) => `<option value="${v}"${+d.fit.crossEvery === v ? " selected" : ""}>${v ? v + " pits" : "none"}</option>`).join("");
    $("#detail").innerHTML = `
      ${ro ? `<div class="banner">Opened from a share link. <button type="button" class="btn" data-act="keep">Save a copy to edit</button></div>`
        : `<h2>Draft · saved in this browser</h2>`}
      <div class="ed-name-row"><input class="ed-name" id="edName" value="${esc(d.name)}" aria-label="Layout name" ${ro ? "readonly" : ""}>
        ${ro ? "" : `<button type="button" class="ren" data-act="rename" title="Rename" aria-label="Rename this layout">✎</button>`}</div>
      <div class="ed-actions">
        <button type="button" class="btn plain" data-act="share">Copy share link</button>
        <button type="button" class="btn plain" data-act="export">Export file</button>
        ${ro ? "" : `<button type="button" class="btn plain" data-act="dup">Duplicate</button>
        <button type="button" class="btn plain danger" data-act="delete">Delete</button>`}
      </div>
      <div class="figs" id="fitFigs"></div>
      <h2 class="items-h">Items <span id="itemsDone">${assigned} of ${d.items.length} assigned</span></h2>
      ${ro ? "" : `<p class="meta hint">Pick an item, then use the tools above the plan. Each item goes on as rooms you click
        (or areas you draw), drawn areas (a rectangle, or a freehand shape with the pen), stands placed with a click, or
        fields: a ${FIELD} × ${FIELD} m box in a ${SAFE} × ${SAFE} m safe space. Change it under the item's name. Click an area,
        stand or field again to remove it; click another item's area to move it to this one. Move (or Esc) goes back to
        moving the plan.</p>`}
      <ul class="items" id="items">${d.items.map((it) => itemRow(d, it)).join("")}</ul>
      ${ro ? "" : `<p><button type="button" class="btn plain" data-act="additem">Add item</button></p>`}
      <h2>Pit fitter <span class="fitting" id="fitStatus" hidden>fitting…</span></h2>
      <div class="fitset">
        <label>Pits needed <input type="number" min="1" step="1" data-fit="needed" value="${d.needed}" ${ro ? "readonly" : ""}></label>
        <label>Pit size <span><input type="number" min="1" max="12" step="0.1" data-fit="pitW" value="${d.fit.pitW}" ${ro ? "readonly" : ""} aria-label="Pit width, along the aisle"> ×
          <input type="number" min="1" max="12" step="0.1" data-fit="pitD" value="${d.fit.pitD}" ${ro ? "readonly" : ""} aria-label="Pit depth"> m</span></label>
        <label>Aisle width <span><input type="number" min="1.5" max="6" step="0.1" data-fit="aisle" value="${d.fit.aisle}" ${ro ? "readonly" : ""}> m</span></label>
        <label>Narrowest beside a column <span><input type="number" min="1" max="6" step="0.1" data-fit="pinch" value="${d.fit.pinch}" ${ro ? "readonly" : ""}> m</span></label>
        <label>Cross aisle after <select data-fit="crossEvery" ${ro ? "disabled" : ""}>${cross}</select></label>
        <label>Clear in front of doors <span><input type="number" min="0" max="15" step="0.5" data-fit="doorClear" value="${d.fit.doorClear}" ${ro ? "readonly" : ""}> m</span></label>
      </div>
      <div id="fitParts"></div>
      <p class="meta">How it fits: ${d.fit.pitW} × ${d.fit.pitD} m pits (width along the aisle × depth), every pit
        facing an aisle no other pit stands in, with at least two thirds of its front open straight onto the
        aisle. Aisles count only inside the pit area, so include them when you draw it. Walls first: pits are
        lined along the walls, backs to the wall, then the middle is filled with single or back-to-back rows,
        then any gap where a pit fits against a wall, in line with a row, or back to back with another pit.
        Cross aisles cut the rows at the same places in every row, so they run straight through; pits backed
        by a wall aren't cut. Pits stay off walls, columns, voids, other items' areas, 0.8 m around fire
        equipment, and a clear zone at each door: the door's width plus 1 m each side, as deep as the setting
        above (and at least 1 m past the door swing) on both sides of the wall, counting only floor reached
        from the door, not through a wall. A gap in a clicked room's walls that no door zone covers gets
        the same zone. Zones are shown in red on the plan; aisles may pass through them. A pit whose aisle
        doesn't lead, at the narrowest-aisle width, to a door or an open edge of the pit area is dropped, and
        a pit standing alone in the floor (no wall behind, no pit beside or behind it) is left out. It tries
        rows both ways, with and without the walls lined, and an L-shaped area cut at its corner, and keeps
        the best: pits count 1, pits against a wall 1.3, each separate run of pits −0.5. A clicked room is
        grown up to 0.4 m to reach its walls. Doors are read from the swing arcs on the plans; on Level -2
        the measured door zones are added. A double-swing door drawn without an arc can be missed: assign a
        Keep clear area in front of it.</p>`;
    updateFitSummary();
    document.title = `${d.name} · Caja Mágica pit layouts`;
  }
  function updateItemsMeta() {
    const d = state.layout, ul = $("#items");
    if (!isDraft(d) || !ul) return;
    ul.innerHTML = d.items.map((it) => itemRow(d, it)).join("");
    const done = $("#itemsDone");
    if (done) done.textContent = `${d.items.filter((it) => d.shapes.some((s) => s.item === it.id)).length} of ${d.items.length} assigned`;
  }
  function updateFitSummary() {
    const d = state.layout, figs = $("#fitFigs"), parts = $("#fitParts");
    if (!isDraft(d) || !figs) return;
    const t = totals(d), st = status(t), has = d.shapes.some((s) => s.item === "pits");
    figs.innerHTML = `
      <div><b>${t.pending ? "…" : t.total}</b><span>pits fit</span></div>
      <div><b>${t.needed}</b><span>needed</span></div>
      <div><b class="${has ? st.cls : ""}">${t.pending || !has ? "–" : Math.abs(t.total - t.needed)}</b><span>${t.total >= t.needed ? "spare" : "short"}</span></div>`;
    const f = fitOf(d);
    if (!has) { parts.innerHTML = `<p class="meta">Assign areas to Pits and the fitter will lay out as many pits as fit.</p>`; return; }
    if (!f) { parts.innerHTML = ""; return; }
    const empty = f.parts.filter((p) => !p.count);
    const rows = f.parts.filter((p) => p.count).map((p) => `<tr><td>${esc(p.name)}<small>${fmt(p.m2)} m² · ${esc(p.dir)}${
      p.dropped ? ` · ${p.dropped} dropped, no way out` : ""}${p.checked === false ? " · no door or open edge found, exits not checked" : ""}</small></td>
      <td class="n">${p.count}</td><td class="n">#${p.first}–${p.last}</td></tr>`).join("")
      + (empty.length ? `<tr><td colspan="3" class="meta">${empty.length} more part${empty.length > 1 ? "s" : ""}
        (${fmt(empty.reduce((a, p) => a + p.m2, 0))} m² in all) too small or narrow for a pit</td></tr>` : "");
    // floor per pit, aisle share included: 15–18 m² for 3 x 3 m pits on 2.7 m aisles, scaled to these
    const per = ((+d.fit.pitW || 3) * ((+d.fit.pitD || 3) + (+d.fit.aisle || 2.7) / 2)) / (3 * (3 + 1.35));
    const perLo = Math.round(15 * per), perHi = Math.round(18 * per);
    const short = t.total < t.needed
      ? `<p class="meta st-short">${t.needed - t.total} short. At about ${fmt(perLo)}–${fmt(perHi)} m² of floor per pit including its aisle, that's roughly ${fmt((t.needed - t.total) * perLo)}–${fmt((t.needed - t.total) * perHi)} m² more pit area.</p>` : "";
    parts.innerHTML = `<table><thead><tr><th>Part of the pit area</th><th class="n">Pits</th><th class="n">Numbers</th></tr></thead>
      <tbody>${rows}</tbody><tfoot><tr><td>Total</td><td class="n">${f.total}</td><td></td></tr></tfoot></table>${short}`;
  }

  // editor events (delegated; the sidebar is re-rendered often)
  const detail = $("#detail");
  detail.addEventListener("click", (e) => {
    const d = state.layout;
    if (!isDraft(d)) return;
    const li = e.target.closest(".item");
    if (li) {
      const id = li.dataset.id;
      if (e.target.closest(".eye")) { if (!d.readOnly) mutate((dd) => { const it = itemOf(dd, id); it.hidden = !it.hidden; }, { full: false }); else { const it = itemOf(d, id); it.hidden = !it.hidden; updateItemsMeta(); drawAll(); } return; }
      if (e.target.closest(".del")) {
        const it = itemOf(d, id), n = d.shapes.filter((s) => s.item === id).length;
        if (n && !confirm(`Remove “${it.name}” and its ${n} area${n > 1 ? "s" : ""}?`)) return;
        if (state.active === id) state.active = "pits";
        mutate((dd) => { dd.items = dd.items.filter((i) => i.id !== id); dd.shapes = dd.shapes.filter((s) => s.item !== id); });
        return;
      }
      if (e.target.closest(".sw")) return;           // colour picker opens itself
      if (state.active !== id) setActive(id);
      return;
    }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    const act = a.dataset.act;
    if (act === "rename") startRename(d.id);
    else if (act === "share") shareLink(d);
    else if (act === "export") exportFile(d);
    else if (act === "dup") createDraft({ ...JSON.parse(JSON.stringify(d)), id: uid("d"), name: d.name + " (copy)" }, "Duplicated.");
    else if (act === "delete") {
      if (!confirm(`Delete “${d.name}” from this browser? This can't be undone.`)) return;
      drafts = drafts.filter((x) => x !== d); saveDrafts(); history.delete(d.id);
      go(PUBLISHED[0] ? PUBLISHED[0].id : (drafts[0] || {}).id, state.mode);
      toast("Draft deleted.");
    } else if (act === "additem") {
      const palette = ["#c2185b", "#0277bd", "#558b2f", "#ef6c00", "#4527a0", "#00838f", "#ad1457", "#827717"];
      const id = uid("i");
      state.active = id;
      mutate((dd) => dd.items.push({ id, name: "New item", color: palette[dd.items.length % palette.length], kind: "select" }));
      const inp = detail.querySelector(`.item[data-id="${id}"] .nm`); if (inp) { inp.focus(); inp.select(); }
    } else if (act === "keep") {
      const copy = cleanDraft(d); copy.name = d.name;
      state.shared = null;
      createDraft(copy, "Saved as a draft in this browser.");
    }
  });
  function setActive(id) {
    // switch the brush without re-rendering the list, so a name field being clicked keeps its focus
    state.active = id;
    detail.querySelectorAll(".item").forEach((x) => x.classList.toggle("active", x.dataset.id === id));
    renderTools();
  }
  detail.addEventListener("focusin", (e) => {
    const li = e.target.closest(".item");
    if (li && e.target.matches(".nm") && state.active !== li.dataset.id) setActive(li.dataset.id);
  });
  detail.addEventListener("change", (e) => {
    const d = state.layout;
    if (!editable()) return;
    const t = e.target, li = t.closest(".item");
    if (t.id === "edName") { const v = t.value.trim() || "Untitled layout"; mutate((dd) => { dd.name = v; }, { full: false }); document.title = `${v} · Caja Mágica pit layouts`; return; }
    if (li && t.matches(".nm")) { const v = t.value.trim() || "Untitled item"; mutate((dd) => { itemOf(dd, li.dataset.id).name = v; }, { full: false }); updateBrush(); return; }
    if (li && t.type === "color") { mutate((dd) => { itemOf(dd, li.dataset.id).color = t.value; }, { full: false }); updateBrush(); return; }
    if (li && t.matches(".kind")) {
      const id = li.dataset.id;
      mutate((dd) => { itemOf(dd, id).kind = KINDS[t.value] ? t.value : "select"; }, { full: false });
      setActive(id); renderTools(); return;
    }
    if (t.dataset.fit) {
      const k = t.dataset.fit, v = +t.value;
      const zeroOK = k === "crossEvery" || k === "doorClear";
      const tooBig = (k === "pitW" || k === "pitD") && (v < 1 || v > 12);
      if (!Number.isFinite(v) || v < 0 || (v === 0 && !zeroOK) || tooBig) { t.value = k === "needed" ? d.needed : d.fit[k]; return; }
      mutate((dd) => { if (k === "needed") dd.needed = Math.round(v); else dd.fit[k] = k === "crossEvery" ? Math.round(v) : Math.round(v * 10) / 10; }, { full: false });
      updateFitSummary();
    }
  });
  detail.addEventListener("input", (e) => {
    // live colour preview while the picker is open
    const li = e.target.closest(".item");
    if (li && e.target.type === "color") { li.style.setProperty("--c", e.target.value); }
  });
  detail.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("input")) e.target.blur(); });

  // ---------- tools ----------
  function renderTools() {
    const on = editable();
    $("#tools").hidden = !on;
    stage.classList.toggle("editing", on);
    // the tools that suit the item being placed
    // Move (the hand) is there for every item: drag moves the plan, a click shows a pit's details
    const it = on ? itemOf(state.layout, state.active) : null, valid = [...KIND_TOOLS[kindOf(it)], "hand"];
    if (on && !valid.includes(state.tool)) state.tool = valid[0];
    stage.classList.toggle("tool-rect", on && state.tool !== "room" && state.tool !== "hand");
    stage.classList.toggle("tool-hand", on && state.tool === "hand");
    document.querySelectorAll("#tools [data-tool]").forEach((b) => {
      b.hidden = on && !valid.includes(b.dataset.tool);
      b.setAttribute("aria-pressed", String(b.dataset.tool === state.tool));
    });
    updateBrush();
  }
  function updateBrush() {
    const d = state.layout, el = $("#brush");
    if (!editable()) { el.innerHTML = ""; return; }
    const it = itemOf(d, state.active) || d.items[0];
    if (it) state.active = it.id;
    el.innerHTML = it ? `<span class="lbl">Assigning to</span> <i style="--c:${esc(it.color)}"></i><b>${esc(it.name)}</b>` : "";
  }
  document.querySelectorAll("#tools [data-tool]").forEach((b) => b.addEventListener("click", () => { state.tool = b.dataset.tool; renderTools(); }));
  $("#undo").addEventListener("click", undo);
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !e.target.matches("input, textarea, select")) {
      if (editable()) { e.preventDefault(); undo(); }
    }
  });

  // ---------- share, export, import ----------
  const b64url = (bytes) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
  const unb64url = (str) => Uint8Array.from(atob(str.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  function pack(d) {
    const idx = new Map(d.items.map((it, i) => [it.id, i]));
    return { v: 1, r: RULES, n: d.name, nd: d.needed, f: [d.fit.aisle, d.fit.pinch, d.fit.crossEvery, d.fit.doorClear, d.fit.pitW, d.fit.pitD],
      it: d.items.map((it) => [it.id, it.name, it.color, kindOf(it)]),
      // shape: [item, level, type (0 room, 1 rectangle, 2 drawn shape, 3 stand, 4 field), coordinates]
      sh: d.shapes.map((s) => {
        const i = idx.get(s.item), r2 = (v) => +(+v).toFixed(2);
        if (s.type === "rect") return [i, s.level, 1, r2(s.x), r2(s.y), r2(s.w), r2(s.h)];
        if (s.type === "poly") return [i, s.level, 2, ...s.pts.map(r2)];
        return [i, s.level, s.type === "point" ? 3 : s.type === "field" ? 4 : 0, r2(s.x), r2(s.y)];
      }) };
  }
  function unpack(p) {
    return cleanDraft({ name: p.n, needed: p.nd, rules: p.r, fit: { aisle: p.f[0], pinch: p.f[1], crossEvery: p.f[2], doorClear: p.f[3], pitW: p.f[4], pitD: p.f[5] },
      items: p.it.map(([id, name, color, kind]) => ({ id, name, color, kind })),
      shapes: p.sh.map(([i, level, t, ...v]) => {
        const item = (p.it[i] || [])[0];
        if (t === 1) return { item, level, type: "rect", x: v[0], y: v[1], w: v[2], h: v[3] };
        if (t === 2) return { item, level, type: "poly", pts: v };
        return { item, level, type: t === 3 ? "point" : t === 4 ? "field" : "room", x: v[0], y: v[1] };
      }) });
  }
  async function shareLink(d) {
    try {
      const bytes = new TextEncoder().encode(JSON.stringify(pack(d)));
      const zipped = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer();
      const url = location.href.split("#")[0] + "#s=" + b64url(new Uint8Array(zipped));
      try { await navigator.clipboard.writeText(url); toast("Share link copied. It holds the whole layout; anyone with it can open a copy."); }
      catch (e) { prompt("Copy this link:", url); }
    } catch (e) { toast("Couldn't make a link in this browser: " + e.message); }
  }
  async function openShared(str) {
    try {
      const raw = await new Response(new Blob([unb64url(str)]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
      const d = unpack(JSON.parse(raw));
      d.id = "shared"; d.readOnly = true;
      state.shared = d;
      return d;
    } catch (e) { toast("That share link couldn't be read."); return null; }
  }
  function exportFile(d) {
    const out = { ...JSON.parse(JSON.stringify(d)), format: "caja-magica-pit-layout", exported: new Date().toISOString() };
    delete out.readOnly;
    const f = fitOf(d);
    if (f) out.fitResult = { total: f.total, parts: f.parts.map(({ name, count, dir, m2 }) => ({ name, count, dir, m2: Math.round(m2) })) };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: "application/json" }));
    a.download = (d.name || "layout").replace(/[^\w\- ]+/g, "").trim().slice(0, 60) + ".json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  $("#importFile").addEventListener("change", async (e) => {
    const file = e.target.files[0]; e.target.value = "";
    if (!file) return;
    try {
      const d = cleanDraft(JSON.parse(await file.text()));
      createDraft(d, `Imported “${d.name}”.`);
    } catch (err) { toast("That file isn't a layout from this site."); }
  });

  // ---------- toast ----------
  let toastTimer = null;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  // ====================================================================================================
  // Tabs and panels
  // ====================================================================================================
  function renderTabs() {
    const box = $("#levelTabs");
    box.innerHTML = "";
    const tabs = [{ id: "all", name: "All levels", n: totals(state.layout).total },
      ...LEVELS.map((lv) => ({ id: lv.id, name: lv.name, n: pitsOn(state.layout, lv.id) }))];
    for (const t of tabs) {
      const b = document.createElement("button");
      b.type = "button"; b.setAttribute("role", "tab"); b.dataset.id = t.id;
      b.setAttribute("aria-selected", String(t.id === state.mode));
      b.innerHTML = `${esc(t.name)}<span class="ct">${t.n ? t.n + " pits" : "–"}</span>`;
      b.addEventListener("click", () => go(state.layout.id, t.id));
      box.appendChild(b);
    }
    // keep the panel titles' counts current
    for (const p of state.panels) if (p.title) {
      const n = pitsOn(state.layout, p.lv.id);
      p.title.className = "ptitle" + (n ? "" : " none");
      p.title.querySelector("span").textContent = n ? n + " pits" : "no pits";
    }
  }

  const imgCache = {};
  function loadImage(lv) {
    if (!imgCache[lv.id]) imgCache[lv.id] = new Promise((res) => { const im = new Image(); im.onload = im.onerror = () => res(); im.src = lv.image; });
    return imgCache[lv.id];
  }
  const textFits = (t, size, room) => t.length * size * 0.56 <= room;

  function drawPanel(p) {
    const lay = state.layout, d = levelData(lay, p.lv.id), draft = isDraft(lay);
    for (const g of [p.gZones, p.gKc, p.gPits, p.gLabels, p.gShapes]) g.textContent = "";
    p.ov.textContent = ""; p.captions = [];
    for (const z of d.zones || []) {
      const r = svgEl("rect", { class: "zone", x: z.rect[0], y: z.rect[1], width: z.rect[2], height: z.rect[3] }, p.gZones);
      svgEl("title", {}, r).textContent = z.name;
    }
    for (const k of d.keepClear || []) {
      const [x, y, w, h] = k.rect, g = svgEl("g", { class: "kc" }, p.gKc);
      svgEl("rect", { x, y, width: w, height: h }, g);
      const size = k.kind === "fire eqpt" ? 0.5 : 0.75, tall = h > w * 1.4;
      if (textFits(k.kind, size, (tall ? h : w) * 0.95)) {
        const t = svgEl("text", { x: x + w / 2, y: y + h / 2, "font-size": size }, g);
        if (tall) t.setAttribute("transform", `rotate(-90 ${x + w / 2} ${y + h / 2})`);
        t.textContent = k.kind;
      }
    }
    for (const b of d.blocks || []) {
      const [x, y, w, h] = b.rect, g = svgEl("g", { class: "blk" }, p.gKc);
      svgEl("rect", { x, y, width: w, height: h }, g);
      const t = svgEl("text", { x: x + w / 2, y: y + h / 2, transform: h > w ? `rotate(-90 ${x + w / 2} ${y + h / 2})` : "" }, g);
      t.textContent = b.name;
    }
    if (draft) {
      const nth = fieldNumbers(lay);
      for (const s of d.shapes || []) {
        const it = itemOf(lay, s.item), gm = geom(s);
        if (!it || it.hidden || !gm) continue;
        const g = svgEl("g", { class: "shp" + (gm.point ? " pt" : gm.field ? " fld" : ""), "data-sid": s.id, style: `--c:${it.color}` }, p.gShapes);
        let name = it.name, tip = `${it.name} · ${fmt(gm.area)} m²`;
        if (gm.field) {
          svgEl("rect", { class: "safe", x: gm.rect[0], y: gm.rect[1], width: SAFE, height: SAFE }, g);
          svgEl("rect", { class: "box", x: gm.inner[0], y: gm.inner[1], width: FIELD, height: FIELD }, g);
          if (nth.has(s.id)) name += " " + nth.get(s.id);
          tip = `${name} · ${FIELD} × ${FIELD} m, ${SAFE} × ${SAFE} m safe space`;
        } else if (gm.point) {
          svgEl("circle", { cx: gm.cx, cy: gm.cy, r: STAND / 2 }, g);
          tip = `${it.name} · stand`;
        } else if (gm.rect) svgEl("rect", { x: gm.rect[0], y: gm.rect[1], width: gm.rect[2], height: gm.rect[3] }, g);
        else svgEl("polygon", { points: gm.poly.join(" ") }, g);
        svgEl("title", {}, g).textContent = tip;
        if (s.item !== "pits") {
          const size = gm.point ? 0.9 : gm.field ? 1.1 : Math.max(0.8, Math.min(2.2, Math.sqrt(gm.area) / 6));
          const t = svgEl("text", { class: "slbl", x: gm.cx, y: gm.point ? gm.cy + STAND / 2 + 0.8 : gm.cy, "font-size": size }, p.gLabels);
          t.textContent = name;
        }
      }
    }
    for (const [x, y, w, h] of d.dashed || []) {
      const g = svgEl("g", { class: "dash" }, p.gPits);
      svgEl("rect", { x, y, width: w, height: h }, g);
    }
    for (const [n, x, y, w, h, ai] of d.pits || []) {
      const g = svgEl("g", { class: "pit", "data-n": n, "data-a": ai }, p.gPits);
      svgEl("rect", { x, y, width: w, height: h }, g);
      svgEl("text", { x: x + w / 2, y: y + h / 2 }, g).textContent = n;
    }
    for (const l of d.labels || []) {
      const t = svgEl("text", { class: "lbl", x: l.x, y: l.y, "font-size": l.size, fill: l.color }, p.gLabels);
      if (l.rot) t.setAttribute("transform", `rotate(${-l.rot} ${l.x} ${l.y})`);
      t.textContent = l.t;
    }
    for (const c of d.captions || []) {
      const div = document.createElement("div");
      div.className = "cap" + (/empty/i.test(c.lines[1] || "") ? " empty" : "");
      div.innerHTML = `${esc(c.lines[0])}<small>${esc(c.lines.slice(1).join(" "))}</small>`;
      p.ov.appendChild(div);
      p.captions.push({ el: div, x: c.x + p.ox, y: c.y + p.oy });
    }
  }
  function drawAll() { for (const p of state.panels) drawPanel(p); apply(); }

  function buildPanels() {
    const lay = state.layout, levels = state.mode === "all" ? LEVELS : [levelById(state.mode)], many = levels.length > 1;
    panelsBox.textContent = ""; state.panels = []; tip.hidden = true; lit = null;
    panelsBox.className = "panels " + (many ? "multi" : "single");
    for (const lv of levels) {
      const d = levelData(lay, lv.id), [ox, oy] = offset(lv), n = pitsOn(lay, lv.id);
      const el = document.createElement("section");
      el.className = "panel";
      const svg = svgEl("svg", { role: "img", "aria-label": `${lv.name} plan`, tabindex: "0" }, el);
      const world = svgEl("g", { transform: `translate(${ox} ${oy})` }, svg);
      const img = svgEl("image", { x: lv.x0, y: lv.y0, width: lv.x1 - lv.x0, height: lv.y1 - lv.y0, preserveAspectRatio: "none" }, world);
      const p = { lv, el, svg, ox, oy, W: 1, H: 1, captions: [],
        gZones: svgEl("g", { class: "l-zones" }, world), gShapes: svgEl("g", { class: "l-zones l-shapes" }, world),
        gKc: svgEl("g", { class: "l-kc" }, world), gPits: svgEl("g", {}, world), gLabels: svgEl("g", { class: "l-labels" }, world),
        gHover: svgEl("g", { class: "hover" }, world) };
      // crosshair, drawn in the shared frame: marks the spot under the pointer on the other levels
      p.xh = svgEl("g", { class: "xh", display: "none" }, svg);
      p.xh1 = svgEl("line", {}, p.xh); p.xh2 = svgEl("line", {}, p.xh); p.xhc = svgEl("circle", {}, p.xh);
      p.ov = document.createElement("div"); p.ov.className = "overlays"; el.appendChild(p.ov);

      if (many) {
        const t = document.createElement("div");
        t.className = "ptitle" + (n ? "" : " none");
        const extra = d.note && !/^No pits/i.test(d.note) ? `<small>${esc(d.note)}</small>` : "";
        t.innerHTML = `<b>${esc(lv.name)}</b><span>${n ? n + " pits" : "no pits"}</span>${extra}`;
        el.appendChild(t); p.title = t;
      } else if (!isDraft(lay)) {
        const msg = d.note || (n ? "" : "No pits on this level in this layout.");
        if (msg) { const nt = document.createElement("div"); nt.className = "note"; nt.textContent = msg; el.appendChild(nt); }
      }
      const loading = document.createElement("div");
      loading.className = "loading"; loading.textContent = "Loading plan…"; el.appendChild(loading);
      loadImage(lv).then(() => { img.setAttribute("href", lv.image); loading.hidden = true; });

      panelsBox.appendChild(el);
      state.panels.push(p);
      drawPanel(p);
      bind(p);
    }
    state.box = fitBox();
    arrange();
    measure();
  }

  // the area to fit: one level's plan, or for all levels the part every plan covers,
  // widened to take in anything this layout draws
  function fitBox() {
    const lay = state.layout, ps = state.panels;
    const crop = (p) => [p.lv.x0 + p.ox, p.lv.y0 + p.oy, p.lv.x1 + p.ox, p.lv.y1 + p.oy];
    if (ps.length === 1) return crop(ps[0]);
    let b = ps.map(crop).reduce((a, c) => [Math.max(a[0], c[0]), Math.max(a[1], c[1]), Math.min(a[2], c[2]), Math.min(a[3], c[3])]);
    const grow = (p, x0, y0, x1, y1) => { b = [Math.min(b[0], x0 + p.ox), Math.min(b[1], y0 + p.oy), Math.max(b[2], x1 + p.ox), Math.max(b[3], y1 + p.oy)]; };
    for (const p of ps) {
      const d = levelData(lay, p.lv.id);
      const rects = [...(d.zones || []).map((z) => z.rect), ...(d.pits || []).map((q) => q.slice(1, 5)), ...(d.dashed || [])];
      for (const [x, y, w, h] of rects) grow(p, x, y, x + w, y + h);
      for (const s of d.shapes || []) { const gm = geom(s); if (gm) grow(p, ...gm.bb); }
    }
    return b;
  }

  // three panels side by side or stacked, whichever shows the plans bigger
  function arrange() {
    const n = state.panels.length;
    if (n < 2) return;
    const W = stage.clientWidth, H = stage.clientHeight, b = state.box;
    const sc = (w, h) => Math.min((w - 24) / (b[2] - b[0]), (h - 52) / (b[3] - b[1]));
    const row = sc(W / n, H) >= sc(W, H / n);
    panelsBox.classList.toggle("row", row);
    panelsBox.classList.toggle("col", !row);
  }
  function measure() {
    for (const p of state.panels) { p.W = p.el.clientWidth || 1; p.H = p.el.clientHeight || 1; }
  }

  // ====================================================================================================
  // View: pan and zoom, shared by all panels
  // ====================================================================================================
  const multi = () => state.panels.length > 1;
  function fitScale() {
    const b = state.box, p = state.panels[0], top = multi() ? 28 : 0;
    return Math.max(0.05, Math.min((p.W - 24) / (b[2] - b[0]), (p.H - 24 - top) / (b[3] - b[1])));
  }
  function apply() {
    const v = state.view;
    for (const p of state.panels) {
      const vx = v.cx - p.W / 2 / v.s, vy = v.cy - p.H / 2 / v.s;
      p.svg.setAttribute("viewBox", `${vx} ${vy} ${p.W / v.s} ${p.H / v.s}`);
      for (const c of p.captions) {
        // keep a caption inside its panel while the spot it labels is in view
        let x = (c.x - vx) * v.s;
        const half = (c.w || (c.w = c.el.offsetWidth)) / 2 + 4;
        if (x >= 0 && x <= p.W) x = Math.max(half, Math.min(p.W - half, x));
        c.el.style.left = x + "px";
        c.el.style.top = (c.y - vy) * v.s + "px";
      }
      if (p.xhOn) p.xhc.setAttribute("r", 7 / v.s);
    }
    stage.classList.toggle("far", v.s < 5);
    stage.classList.toggle("mid", v.s >= 5 && v.s < 12);
    // scale bar: a round length between 50 and 160 px
    const steps = [1, 2, 5, 10, 20, 50, 100, 200];
    const m = steps.find((x) => x * v.s >= 50) || 200;
    $("#scalebar i").style.width = m * v.s + "px";
    $("#scalebar span").textContent = `${m} m`;
  }
  function setView(cx, cy, s) {
    if (!state.panels.length) return;
    s = Math.max(fitScale() * 0.6, Math.min(80, s));
    state.view = { cx, cy, s }; apply();
  }
  function fit() {
    const b = state.box, s = fitScale();
    state.touched = false;
    // with level titles, nudge the plan down so the title doesn't cover it
    setView((b[0] + b[2]) / 2, (b[1] + b[3]) / 2 - (multi() ? 14 / s : 0), s);
  }
  function zoomAt(p, px, py, factor) {
    state.touched = true;
    const v = state.view, wx = v.cx + (px - p.W / 2) / v.s, wy = v.cy + (py - p.H / 2) / v.s;
    const s = Math.max(fitScale() * 0.6, Math.min(80, v.s * factor));
    setView(wx - (px - p.W / 2) / s, wy - (py - p.H / 2) / s, s);
  }
  const zoomCentre = (f) => { const p = state.panels[0]; if (p) zoomAt(p, p.W / 2, p.H / 2, f); };
  // panel pixels -> that level's own metres
  const toLocal = (p, x, y) => {
    const v = state.view;
    return [v.cx + (x - p.W / 2) / v.s - p.ox, v.cy + (y - p.H / 2) / v.s - p.oy];
  };

  const ptrs = new Map();
  let pinch = null, moved = 0, drawing = null;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const snap = (v) => Math.round(v * 10) / 10;

  function bind(p) {
    const s = p.svg;
    const loc = (e) => { const r = p.el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    s.addEventListener("wheel", (e) => {
      e.preventDefault();
      const [x, y] = loc(e);
      zoomAt(p, x, y, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
      cross(p, x, y);
    }, { passive: false });
    s.addEventListener("pointerdown", (e) => {
      if (e.button > 0) return;
      s.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      moved = 0;
      if (ptrs.size === 1 && editable() && (state.tool === "rect" || state.tool === "pen")) {
        const [lx, ly] = toLocal(p, ...loc(e));
        drawing = state.tool === "pen" ? { p, pen: true, pts: [lx, ly] } : { p, x0: snap(lx), y0: snap(ly), x1: snap(lx), y1: snap(ly) };
      }
      if (ptrs.size === 2) {
        drawing = null; clearHover(p);
        const [a, b] = [...ptrs.values()]; pinch = { d: dist(a, b), m: mid(a, b) };
      }
      stage.classList.add("dragging");
    });
    s.addEventListener("pointermove", (e) => {
      if (!ptrs.has(e.pointerId)) { hover(e, p, loc(e)); return; }
      const prev = ptrs.get(e.pointerId), cur = [e.clientX, e.clientY], v = state.view;
      ptrs.set(e.pointerId, cur);
      moved += Math.abs(cur[0] - prev[0]) + Math.abs(cur[1] - prev[1]);
      if (drawing && drawing.p === p && ptrs.size === 1) {
        const [lx, ly] = toLocal(p, ...loc(e));
        if (drawing.pen) {
          const P = drawing.pts, n = P.length;
          if (Math.hypot(lx - P[n - 2], ly - P[n - 1]) >= 0.2) P.push(lx, ly);
        } else { drawing.x1 = snap(lx); drawing.y1 = snap(ly); }
        showDrawing(p);
        return;
      }
      if (ptrs.size === 1) {
        state.touched = true;
        setView(v.cx - (cur[0] - prev[0]) / v.s, v.cy - (cur[1] - prev[1]) / v.s, v.s);
        if (moved > 4) tip.hidden = true;
      } else if (ptrs.size === 2 && pinch) {
        const [a, b] = [...ptrs.values()], d = dist(a, b), m = mid(a, b), r = p.el.getBoundingClientRect();
        setView(v.cx - (m[0] - pinch.m[0]) / v.s, v.cy - (m[1] - pinch.m[1]) / v.s, v.s);
        zoomAt(p, m[0] - r.left, m[1] - r.top, d / pinch.d);
        pinch = { d, m }; moved = 99;
      }
    });
    const up = (e) => {
      if (!ptrs.delete(e.pointerId)) return;
      if (ptrs.size < 2) pinch = null;
      if (!ptrs.size) stage.classList.remove("dragging");
      if (drawing && drawing.pen && drawing.p === p && e.type === "pointerup" && moved >= 5) {
        const pts = simplify(drawing.pts, 0.15); drawing = null; clearHover(p);
        if (pts.length >= 6 && polyArea(pts) >= 1) addPoly(p, pts); else toast("Too small: draw round an area of at least 1 m².");
        return;
      }
      if (drawing && drawing.p === p && e.type === "pointerup" && moved >= 5) {
        const dr = drawing; drawing = null; clearHover(p);
        const x = Math.min(dr.x0, dr.x1), y = Math.min(dr.y0, dr.y1), w = snap(Math.abs(dr.x1 - dr.x0)), h = snap(Math.abs(dr.y1 - dr.y0));
        if (w >= 1 && h >= 1) addRect(p, x, y, w, h); else toast("Too small: drag out an area at least 1 × 1 m.");
        return;
      }
      drawing = null;
      if (moved < 5 && e.type === "pointerup") {
        if (editable() && state.tool !== "hand") editClick(p, ...toLocal(p, ...loc(e)));
        else tap(e, p, loc(e));
      }
    };
    s.addEventListener("pointerup", up);
    s.addEventListener("pointercancel", up);
    s.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "mouse" && !ptrs.size) { tip.hidden = true; cross(null); clearHover(p); }
    });
    s.addEventListener("dblclick", (e) => { if (editable() && state.tool !== "hand") return; const [x, y] = loc(e); zoomAt(p, x, y, 2); });
    s.addEventListener("keydown", (e) => {
      const v = state.view, k = e.key, step = 60 / v.s;
      if (k === "+" || k === "=") zoomCentre(1.4);
      else if (k === "-" || k === "_") zoomCentre(1 / 1.4);
      else if (k === "0") fit();
      else if (k === "ArrowLeft") { state.touched = true; setView(v.cx - step, v.cy, v.s); }
      else if (k === "ArrowRight") { state.touched = true; setView(v.cx + step, v.cy, v.s); }
      else if (k === "ArrowUp") { state.touched = true; setView(v.cx, v.cy - step, v.s); }
      else if (k === "ArrowDown") { state.touched = true; setView(v.cx, v.cy + step, v.s); }
      else return;
      e.preventDefault();
    });
  }
  // Esc drops whatever is being drawn and switches to Move
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !editable()) return;
    if (e.target.matches && e.target.matches("input, textarea, select")) e.target.blur();   // e.g. still in an item's name after picking it
    if (drawing) { const p = drawing.p; drawing = null; clearHover(p); }
    state.tool = "hand"; renderTools();
  });
  $("#zoomIn").addEventListener("click", () => zoomCentre(1.5));
  $("#zoomOut").addEventListener("click", () => zoomCentre(1 / 1.5));
  $("#zoomFit").addEventListener("click", fit);

  new ResizeObserver(() => {
    if (!state.panels.length) return;
    arrange(); measure();
    if (state.touched) apply(); else fit();
  }).observe(stage);

  // ---------- editing on the plan ----------
  function activeItem() { const d = state.layout; return itemOf(d, state.active) || null; }
  function editClick(p, x, y) {
    const d = state.layout, it = activeItem(), lid = p.lv.id;
    if (!it) { toast("Pick an item in the list first."); return; }
    if (state.tool === "point" || state.tool === "field") {
      const mark = shapeAt(d, lid, x, y, true);
      if (mark) {
        const was = itemOf(d, mark.item);
        if (mark.item === it.id) { mutate((dd) => { dd.shapes = dd.shapes.filter((s) => s.id !== mark.id); }, { full: false }); toast(`Removed from ${it.name}.`); }
        else toast(`That's ${was ? was.name : "another item"}. Pick it in the list to move or remove it.`);
        return;
      }
      mutate((dd) => dd.shapes.push({ id: uid("s"), item: it.id, level: lid, type: state.tool, x: snap(x), y: snap(y) }), { full: false });
      hoverRoom(p, x, y);
      return;
    }
    const hit = shapeAt(d, lid, x, y);
    if (hit) {
      const was = itemOf(d, hit.item);
      if (hit.item === it.id) { mutate((dd) => { dd.shapes = dd.shapes.filter((s) => s.id !== hit.id); }, { full: false }); toast(`Removed from ${it.name}.`); }
      else { mutate((dd) => { dd.shapes.find((s) => s.id === hit.id).item = it.id; }, { full: false }); toast(`Moved from ${was ? was.name : "another item"} to ${it.name}.`); }
      return;
    }
    if (state.tool === "rect" || state.tool === "pen") {
      toast(state.tool === "pen" ? "Hold and draw round the area; let go to close it." : "Drag to draw an area.");
      return;
    }
    const r = roomAt(lid, x, y);
    if (!r) { toast("No enclosed room here. Use Rectangle or Pen to mark an open area."); return; }
    mutate((dd) => dd.shapes.push({ id: uid("s"), item: it.id, level: lid, type: "room", x: r.cx, y: r.cy }), { full: false });
    hoverRoom(p, x, y);
  }
  function addPoly(p, pts) {
    const it = activeItem();
    if (!it) { toast("Pick an item in the list first."); return; }
    mutate((dd) => dd.shapes.push({ id: uid("s"), item: it.id, level: p.lv.id, type: "poly", pts: pts.map((v) => +v.toFixed(2)) }), { full: false });
  }
  // Douglas-Peucker: drop points within tol of the line through their neighbours
  function simplify(pts, tol) {
    const n = pts.length / 2;
    if (n < 3) return pts.slice();
    const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const ax = pts[2 * a], ay = pts[2 * a + 1], bx = pts[2 * b], by = pts[2 * b + 1], L = Math.hypot(bx - ax, by - ay) || 1e-9;
      let far = -1, fd = tol;
      for (let i = a + 1; i < b; i++) {
        const dd = Math.abs((bx - ax) * (ay - pts[2 * i + 1]) - (ax - pts[2 * i]) * (by - ay)) / L;
        if (dd > fd) { fd = dd; far = i; }
      }
      if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[2 * i], pts[2 * i + 1]);
    return out;
  }
  function polyArea(P) { let a = 0; for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) a += P[j] * P[i + 1] - P[i] * P[j + 1]; return Math.abs(a / 2); }
  function addRect(p, x, y, w, h) {
    const it = activeItem();
    if (!it) { toast("Pick an item in the list first."); return; }
    mutate((dd) => dd.shapes.push({ id: uid("s"), item: it.id, level: p.lv.id, type: "rect", x, y, w, h }), { full: false });
  }
  function clearHover(p) { p.gHover.textContent = ""; }
  function hoverRoom(p, x, y) {
    clearHover(p);
    const d = state.layout, it = activeItem();
    const colour = it ? it.color : "#111";
    if (state.tool === "point" || state.tool === "field") {
      // the stand or field under the pointer, or where a new one would go
      const m = shapeAt(d, p.lv.id, x, y, true), cx = m ? m.x : snap(x), cy = m ? m.y : snap(y), cls = m ? (m.item === state.active ? "rm" : "mv") : "add";
      if ((m ? m.type : state.tool) === "field") {
        svgEl("rect", { class: cls, x: cx - SAFE / 2, y: cy - SAFE / 2, width: SAFE, height: SAFE, style: `--c:${colour}` }, p.gHover);
        svgEl("rect", { class: cls + " box", x: cx - FIELD / 2, y: cy - FIELD / 2, width: FIELD, height: FIELD, style: `--c:${colour}` }, p.gHover);
      } else svgEl("circle", { class: cls, cx, cy, r: STAND / 2, style: `--c:${colour}` }, p.gHover);
      return;
    }
    const s = shapeAt(d, p.lv.id, x, y);
    const gm = s ? geom(s) : state.tool === "room" ? (() => { const r = roomAt(p.lv.id, x, y); return r && { poly: r.pts, area: r.area }; })() : null;
    if (!gm) return;
    const el = gm.rect ? svgEl("rect", { x: gm.rect[0], y: gm.rect[1], width: gm.rect[2], height: gm.rect[3] }, p.gHover)
      : svgEl("polygon", { points: gm.poly.join(" ") }, p.gHover);
    el.setAttribute("style", `--c:${colour}`);
    el.setAttribute("class", s ? (s.item === state.active ? "rm" : "mv") : "add");
  }
  function showDrawing(p) {
    clearHover(p);
    const dr = drawing, it = activeItem();
    if (dr.pen) {
      svgEl("polygon", { class: "add", points: dr.pts.join(" "), style: `--c:${it ? it.color : "#111"}` }, p.gHover);
      return;
    }
    const x = Math.min(dr.x0, dr.x1), y = Math.min(dr.y0, dr.y1), w = Math.abs(dr.x1 - dr.x0), h = Math.abs(dr.y1 - dr.y0);
    svgEl("rect", { class: "add", x, y, width: w, height: h, style: `--c:${it ? it.color : "#111"}` }, p.gHover);
    const t = svgEl("text", { class: "dim", x: x + w / 2, y: y + h / 2, "font-size": Math.max(0.6, Math.min(w, h) / 6) }, p.gHover);
    t.textContent = `${w.toFixed(1)} × ${h.toFixed(1)} m`;
  }

  // ---------- crosshair: the same spot on the other levels ----------
  // mouse: follows the pointer and shows on the other panels; touch: a tap pins it on every panel
  function cross(src, x, y, everywhere) {
    const v = state.view;
    const wx = src ? v.cx + (x - src.W / 2) / v.s : 0, wy = src ? v.cy + (y - src.H / 2) / v.s : 0;
    for (const p of state.panels) {
      const on = !!src && multi() && (everywhere || p !== src);
      p.xhOn = on;
      p.xh.setAttribute("display", on ? "inline" : "none");
      if (!on) continue;
      const L = 5000;
      for (const [ln, a] of [[p.xh1, [wx - L, wy, wx + L, wy]], [p.xh2, [wx, wy - L, wx, wy + L]]]) {
        ln.setAttribute("x1", a[0]); ln.setAttribute("y1", a[1]); ln.setAttribute("x2", a[2]); ln.setAttribute("y2", a[3]);
      }
      p.xhc.setAttribute("cx", wx); p.xhc.setAttribute("cy", wy); p.xhc.setAttribute("r", 7 / v.s);
    }
  }

  // ---------- pit tooltip ----------
  function pitText(g) {
    const a = totals(state.layout).areas[+g.dataset.a];
    return `Pit ${g.dataset.n}${a ? " · " + a.name : ""}`;
  }
  let lit = null;
  function light(g) { if (lit) lit.classList.remove("on"); lit = g; if (g) g.classList.add("on"); }
  function showTip(p, x, y, text) {
    const r = p.el.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    tip.textContent = text;
    tip.style.left = x + r.left - sr.left + "px";
    tip.style.top = y + r.top - sr.top + "px";
    tip.hidden = false;
  }
  function hover(e, p, [x, y]) {
    if (e.pointerType !== "mouse") return;
    cross(p, x, y);
    if (editable() && state.tool !== "hand") hoverRoom(p, ...toLocal(p, x, y));
    else if (editable()) clearHover(p);
    const g = e.target.closest && e.target.closest(".pit");
    if (g) { showTip(p, x, y, pitText(g)); return; }
    const sh = isDraft(state.layout) && e.target.closest && e.target.closest(".shp");
    if (sh) { const t = sh.querySelector("title"); showTip(p, x, y, t ? t.textContent : ""); return; }
    tip.hidden = true;
  }
  function tap(e, p, [x, y]) {
    if (e.pointerType !== "mouse") cross(p, x, y, true);
    const g = e.target.closest && e.target.closest(".pit");
    if (!g) { light(null); if (e.pointerType !== "mouse") tip.hidden = true; return; }
    light(g); showTip(p, x, y, pitText(g));
  }

  // ---------- layers ----------
  document.querySelectorAll("#layers input").forEach((cb) => {
    cb.addEventListener("change", () => stage.classList.toggle("hide-" + cb.dataset.layer, !cb.checked));
  });

  // ====================================================================================================
  // Routing: #<layout>/<all|level>, or #s=<share data>
  // ====================================================================================================
  function go(layoutId, mode) {
    const lay = findLayout(layoutId) || PUBLISHED[0] || drafts[0];
    if (!lay) return;
    const m = mode === "all" || levelById(mode) ? mode : "all";
    const h = lay.id === "shared" ? location.hash : `#${lay.id}/${m}`;
    if (lay.id !== "shared" && location.hash !== h) history_replace(h);
    const layoutChanged = state.layout !== lay, modeChanged = state.mode !== m || !state.panels.length;
    state.layout = lay; state.mode = m;
    document.body.classList.toggle("all-levels", m === "all");
    if (layoutChanged) { renderList(); renderDetail(); }
    renderTools();
    renderTabs();
    if (isDraft(lay)) scheduleFit();
    if (!layoutChanged && !modeChanged) return;
    buildPanels();
    // keep the spot and zoom the user picked when switching level or layout; otherwise fit
    if (state.touched) setView(state.view.cx, state.view.cy, state.view.s); else fit();
  }
  const history_replace = (h) => window.history.replaceState(null, "", h);
  async function route() {
    const raw = location.hash.slice(1);
    if (raw.startsWith("s=")) {
      const d = await openShared(raw.slice(2));
      if (d) { renderList(); go("shared", "all"); return; }
    }
    const [a, b] = decodeURIComponent(raw).split("/");
    go(a, b);
  }
  window.addEventListener("hashchange", route);

  if (!LEVELS.length) { $("#detail").textContent = "No plan data found."; return; }
  renderList();
  route();
  // load the other levels' plans in the background
  setTimeout(() => LEVELS.forEach(loadImage), 1500);
})();
