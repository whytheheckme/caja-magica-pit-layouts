// Caja Mágica pit layout viewer. No build step: data comes from data/levels.js and data/layouts.js.
// Layout data is in each level's own metres. Every level also has an offset (ox, oy) into one shared
// frame (Level -2 metres), so the panels of "All levels" show the same spot of the building at one scale.
(() => {
  "use strict";
  const CM = window.CM || {};
  const LEVELS = CM.levels || [];
  const LAYOUTS = CM.layouts || [];
  const NS = "http://www.w3.org/2000/svg";
  const $ = (s) => document.querySelector(s);
  const svgEl = (tag, attrs, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const stage = $("#stage"), panelsBox = $("#panels"), tip = $("#tip");
  // view: centre (cx, cy) in the shared frame and scale s in px per metre, the same for every panel
  const state = { layout: null, mode: "all", panels: [], box: [0, 0, 1, 1], view: { cx: 0, cy: 0, s: 1 }, touched: false };

  const pitsOn = (lay, lid) => ((lay.levels[lid] || {}).pits || []).length;
  const status = (lay) => {
    const d = lay.total - lay.needed;
    return d >= 0 ? { text: d === 0 ? "exactly enough" : `${d} spare`, cls: "st-ok" } : { text: `${-d} short`, cls: "st-short" };
  };
  const levelById = (id) => LEVELS.find((l) => l.id === id);
  const offset = (lv) => [lv.ox || 0, lv.oy || 0];

  // ---------- layout list, picker and details ----------
  function renderList() {
    const ol = $("#layoutList"), sel = $("#layoutSelect");
    ol.innerHTML = ""; sel.innerHTML = "";
    for (const lay of LAYOUTS) {
      const st = status(lay);
      const li = document.createElement("li");
      li.innerHTML = `<button type="button" class="lay" data-id="${esc(lay.id)}">
          <span class="code">${esc(lay.code)}</span><span class="nm">${esc(lay.name)}</span>
          <span class="tot">${lay.total}</span>
          <span class="sub"><span>${esc(lay.subtitle || "")}</span><span class="${st.cls}">${st.text}</span></span>
        </button>`;
      ol.appendChild(li);
      const o = document.createElement("option");
      o.value = lay.id; o.textContent = `${lay.code}. ${lay.name} (${lay.total}, ${st.text})`;
      sel.appendChild(o);
    }
    ol.addEventListener("click", (e) => {
      const b = e.target.closest(".lay");
      if (b) go(b.dataset.id, state.mode);
    });
    sel.addEventListener("change", () => go(sel.value, state.mode));
  }

  function renderDetail() {
    const lay = state.layout, st = status(lay);
    document.querySelectorAll(".lay").forEach((b) => b.setAttribute("aria-current", String(b.dataset.id === lay.id)));
    $("#layoutSelect").value = lay.id;
    const rows = lay.areas.map((a) => `<tr><td>${esc(a.name)}</td><td>${esc(levelById(a.level)?.name || a.level)}</td>
        <td class="n">${a.count}</td><td class="n">#${a.first}–${a.last}</td></tr>`).join("");
    const dashed = lay.spareIfDashed ? `<p class="meta">Dashed pits on the plan: ${lay.spareIfDashed} more places, only if the conditions in the notes are met.</p>` : "";
    const notes = (lay.notes || []).map(([k, t]) => `<li class="${esc(k)}">${esc(t)}</li>`).join("");
    const pdf = lay.pdf ? `<p class="links"><a href="${encodeURI(lay.pdf.href)}" target="_blank" rel="noopener">${esc(lay.pdf.label)}</a></p>` : "";
    $("#detail").innerHTML = `
      <h2>Layout ${esc(lay.code)}</h2>
      <h1>${esc(lay.name)}</h1>
      <p class="subtitle">${esc(lay.subtitle || "")}</p>
      <div class="figs">
        <div><b>${lay.total}</b><span>pits placed</span></div>
        <div><b>${lay.needed}</b><span>needed</span></div>
        <div><b class="${st.cls}">${Math.abs(lay.total - lay.needed)}</b><span>${lay.total >= lay.needed ? "spare" : "short"}</span></div>
      </div>
      <p>${esc(lay.summary || "")}</p>
      <table><thead><tr><th>Area</th><th>Level</th><th class="n">Pits</th><th class="n">Numbers</th></tr></thead>
        <tbody>${rows}</tbody><tfoot><tr><td colspan="2">Total</td><td class="n">${lay.total}</td><td></td></tr></tfoot></table>
      ${dashed}
      <h2>Notes</h2><ul class="notes">${notes}</ul>
      ${pdf}
      <p class="meta">3 × 3 m pits drawn to scale on the venue's IMPLANTACIÓN plans${lay.date ? ` · updated ${esc(lay.date)}` : ""}.</p>`;
    document.title = `${lay.code}. ${lay.name} · Caja Mágica pit layouts`;
  }

  function renderTabs() {
    const box = $("#levelTabs");
    box.innerHTML = "";
    const tabs = [{ id: "all", name: "All levels", n: state.layout.total },
      ...LEVELS.map((lv) => ({ id: lv.id, name: lv.name, n: pitsOn(state.layout, lv.id) }))];
    for (const t of tabs) {
      const b = document.createElement("button");
      b.type = "button"; b.setAttribute("role", "tab"); b.dataset.id = t.id;
      b.setAttribute("aria-selected", String(t.id === state.mode));
      b.innerHTML = `${esc(t.name)}<span class="ct">${t.n ? t.n + " pits" : "–"}</span>`;
      b.addEventListener("click", () => go(state.layout.id, t.id));
      box.appendChild(b);
    }
  }

  // ---------- panels: one per level shown ----------
  const imgCache = {};
  function loadImage(lv) {
    if (!imgCache[lv.id]) imgCache[lv.id] = new Promise((res) => { const im = new Image(); im.onload = im.onerror = () => res(); im.src = lv.image; });
    return imgCache[lv.id];
  }
  const textFits = (t, size, room) => t.length * size * 0.56 <= room;

  function drawLevel(d, gZones, gKc, gPits, gLabels) {
    for (const z of d.zones || []) {
      const r = svgEl("rect", { class: "zone", x: z.rect[0], y: z.rect[1], width: z.rect[2], height: z.rect[3] }, gZones);
      svgEl("title", {}, r).textContent = z.name;
    }
    for (const k of d.keepClear || []) {
      const [x, y, w, h] = k.rect, g = svgEl("g", { class: "kc" }, gKc);
      svgEl("rect", { x, y, width: w, height: h }, g);
      const size = k.kind === "fire eqpt" ? 0.5 : 0.75, tall = h > w * 1.4;
      if (textFits(k.kind, size, (tall ? h : w) * 0.95)) {
        const t = svgEl("text", { x: x + w / 2, y: y + h / 2, "font-size": size }, g);
        if (tall) t.setAttribute("transform", `rotate(-90 ${x + w / 2} ${y + h / 2})`);
        t.textContent = k.kind;
      }
    }
    for (const b of d.blocks || []) {
      const [x, y, w, h] = b.rect, g = svgEl("g", { class: "blk" }, gKc);
      svgEl("rect", { x, y, width: w, height: h }, g);
      const t = svgEl("text", { x: x + w / 2, y: y + h / 2, transform: h > w ? `rotate(-90 ${x + w / 2} ${y + h / 2})` : "" }, g);
      t.textContent = b.name;
    }
    for (const [x, y, w, h] of d.dashed || []) {
      const g = svgEl("g", { class: "dash" }, gPits);
      svgEl("rect", { x, y, width: w, height: h }, g);
    }
    for (const [n, x, y, w, h, ai] of d.pits || []) {
      const g = svgEl("g", { class: "pit", "data-n": n, "data-a": ai }, gPits);
      svgEl("rect", { x, y, width: w, height: h }, g);
      svgEl("text", { x: x + w / 2, y: y + h / 2 }, g).textContent = n;
    }
    for (const l of d.labels || []) {
      const t = svgEl("text", { class: "lbl", x: l.x, y: l.y, "font-size": l.size, fill: l.color }, gLabels);
      if (l.rot) t.setAttribute("transform", `rotate(${-l.rot} ${l.x} ${l.y})`);
      t.textContent = l.t;
    }
  }

  function buildPanels() {
    const lay = state.layout, levels = state.mode === "all" ? LEVELS : [levelById(state.mode)], many = levels.length > 1;
    panelsBox.textContent = ""; state.panels = []; tip.hidden = true; lit = null;
    panelsBox.className = "panels " + (many ? "multi" : "single");
    for (const lv of levels) {
      const d = lay.levels[lv.id] || {}, [ox, oy] = offset(lv), n = pitsOn(lay, lv.id);
      const el = document.createElement("section");
      el.className = "panel";
      const svg = svgEl("svg", { role: "img", "aria-label": `${lv.name} plan`, tabindex: "0" }, el);
      const world = svgEl("g", { transform: `translate(${ox} ${oy})` }, svg);
      const img = svgEl("image", { x: lv.x0, y: lv.y0, width: lv.x1 - lv.x0, height: lv.y1 - lv.y0, preserveAspectRatio: "none" }, world);
      drawLevel(d, svgEl("g", { class: "l-zones" }, world), svgEl("g", { class: "l-kc" }, world),
        svgEl("g", {}, world), svgEl("g", { class: "l-labels" }, world));
      // crosshair, drawn in the shared frame: marks the spot under the pointer on the other levels
      const xh = svgEl("g", { class: "xh", display: "none" }, svg);
      const xh1 = svgEl("line", {}, xh), xh2 = svgEl("line", {}, xh), xhc = svgEl("circle", {}, xh);

      const ov = document.createElement("div");
      ov.className = "overlays"; el.appendChild(ov);
      const captions = (d.captions || []).map((c) => {
        const div = document.createElement("div");
        div.className = "cap" + (/empty/i.test(c.lines[1] || "") ? " empty" : "");
        div.innerHTML = `${esc(c.lines[0])}<small>${esc(c.lines.slice(1).join(" "))}</small>`;
        ov.appendChild(div);
        return { el: div, x: c.x + ox, y: c.y + oy };
      });

      if (many) {
        const t = document.createElement("div");
        t.className = "ptitle" + (n ? "" : " none");
        const extra = d.note && !/^No pits/i.test(d.note) ? `<small>${esc(d.note)}</small>` : "";
        t.innerHTML = `<b>${esc(lv.name)}</b><span>${n ? n + " pits" : "no pits"}</span>${extra}`;
        el.appendChild(t);
      } else {
        const msg = d.note || (n ? "" : "No pits on this level in this layout.");
        if (msg) { const nt = document.createElement("div"); nt.className = "note"; nt.textContent = msg; el.appendChild(nt); }
      }
      const loading = document.createElement("div");
      loading.className = "loading"; loading.textContent = "Loading plan…"; el.appendChild(loading);
      loadImage(lv).then(() => { img.setAttribute("href", lv.image); loading.hidden = true; });

      panelsBox.appendChild(el);
      const p = { lv, el, svg, ox, oy, captions, xh, xh1, xh2, xhc, W: 1, H: 1 };
      state.panels.push(p);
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
    for (const p of ps) {
      const d = lay.levels[p.lv.id] || {};
      const rects = [...(d.zones || []).map((z) => z.rect), ...(d.pits || []).map((q) => q.slice(1, 5)), ...(d.dashed || [])];
      for (const [x, y, w, h] of rects) {
        b = [Math.min(b[0], x + p.ox), Math.min(b[1], y + p.oy), Math.max(b[2], x + w + p.ox), Math.max(b[3], y + h + p.oy)];
      }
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

  // ---------- view: pan and zoom, shared by all panels ----------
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

  const ptrs = new Map();
  let pinch = null, moved = 0;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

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
      s.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      moved = 0;
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: dist(a, b), m: mid(a, b) }; }
      stage.classList.add("dragging");
    });
    s.addEventListener("pointermove", (e) => {
      if (!ptrs.has(e.pointerId)) { hover(e, p, loc(e)); return; }
      const prev = ptrs.get(e.pointerId), cur = [e.clientX, e.clientY], v = state.view;
      ptrs.set(e.pointerId, cur);
      if (ptrs.size === 1) {
        state.touched = true;
        moved += Math.abs(cur[0] - prev[0]) + Math.abs(cur[1] - prev[1]);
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
      if (moved < 5 && e.type === "pointerup") tap(e, p, loc(e));
    };
    s.addEventListener("pointerup", up);
    s.addEventListener("pointercancel", up);
    s.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "mouse" && !ptrs.size) { tip.hidden = true; cross(null); }
    });
    s.addEventListener("dblclick", (e) => { const [x, y] = loc(e); zoomAt(p, x, y, 2); });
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
  $("#zoomIn").addEventListener("click", () => zoomCentre(1.5));
  $("#zoomOut").addEventListener("click", () => zoomCentre(1 / 1.5));
  $("#zoomFit").addEventListener("click", fit);

  new ResizeObserver(() => {
    if (!state.panels.length) return;
    arrange(); measure();
    if (state.touched) apply(); else fit();
  }).observe(stage);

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
    const a = state.layout.areas[+g.dataset.a];
    return `Pit ${g.dataset.n}${a ? " · " + a.name : ""}`;
  }
  let lit = null;
  function light(g) { if (lit) lit.classList.remove("on"); lit = g; if (g) g.classList.add("on"); }
  function showTip(p, x, y, g) {
    const r = p.el.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    tip.textContent = pitText(g);
    tip.style.left = x + r.left - sr.left + "px";
    tip.style.top = y + r.top - sr.top + "px";
    tip.hidden = false;
  }
  function hover(e, p, [x, y]) {
    if (e.pointerType !== "mouse") return;
    cross(p, x, y);
    const g = e.target.closest && e.target.closest(".pit");
    if (g) showTip(p, x, y, g); else tip.hidden = true;
  }
  function tap(e, p, [x, y]) {
    if (e.pointerType !== "mouse") cross(p, x, y, true);
    const g = e.target.closest && e.target.closest(".pit");
    if (!g) { light(null); if (e.pointerType !== "mouse") tip.hidden = true; return; }
    light(g); showTip(p, x, y, g);
  }

  // ---------- layers ----------
  document.querySelectorAll("#layers input").forEach((cb) => {
    cb.addEventListener("change", () => stage.classList.toggle("hide-" + cb.dataset.layer, !cb.checked));
  });

  // ---------- routing: #<layout>/<all|level> ----------
  function go(layoutId, mode) {
    const lay = LAYOUTS.find((l) => l.id === layoutId) || LAYOUTS[0];
    const m = mode === "all" || levelById(mode) ? mode : "all";
    const h = `#${lay.id}/${m}`;
    if (location.hash !== h) history.replaceState(null, "", h);
    const layoutChanged = state.layout !== lay, modeChanged = state.mode !== m || !state.panels.length;
    state.layout = lay; state.mode = m;
    document.body.classList.toggle("all-levels", m === "all");
    if (layoutChanged) renderDetail();
    renderTabs();
    if (!layoutChanged && !modeChanged) return;
    buildPanels();
    // keep the spot and zoom the user picked when switching level or layout; otherwise fit
    if (state.touched) setView(state.view.cx, state.view.cy, state.view.s); else fit();
  }
  window.addEventListener("hashchange", () => {
    const [a, b] = decodeURIComponent(location.hash.slice(1)).split("/");
    go(a, b);
  });

  if (!LAYOUTS.length || !LEVELS.length) {
    $("#detail").textContent = "No layout data found.";
    return;
  }
  renderList();
  const [a, b] = decodeURIComponent(location.hash.slice(1)).split("/");
  go(a, b);
  // load the other levels' plans in the background
  setTimeout(() => LEVELS.forEach(loadImage), 1500);
})();
