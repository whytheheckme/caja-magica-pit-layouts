// Caja Mágica pit layout viewer. No build step: data comes from data/levels.js and data/layouts.js.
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

  const svg = $("#plan"), stage = $("#stage"), img = $("#planImg");
  const gZones = $("#gZones"), gKc = $("#gKc"), gPits = $("#gPits"), gLabels = $("#gLabels");
  const overlays = $("#overlays"), tip = $("#tip"), note = $("#levelNote"), loading = $("#loading");

  const state = { layout: null, level: null, view: { x: 0, y: 0, s: 1 }, captions: [] };

  const pitsOn = (lay, lid) => ((lay.levels[lid] || {}).pits || []).length;
  const status = (lay) => {
    const d = lay.total - lay.needed;
    return d >= 0 ? { text: d === 0 ? "exactly enough" : `${d} spare`, cls: "st-ok" } : { text: `${-d} short`, cls: "st-short" };
  };
  const levelById = (id) => LEVELS.find((l) => l.id === id);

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
      if (b) go(b.dataset.id, null);
    });
    sel.addEventListener("change", () => go(sel.value, null));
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
    for (const lv of LEVELS) {
      const n = pitsOn(state.layout, lv.id);
      const b = document.createElement("button");
      b.type = "button"; b.setAttribute("role", "tab"); b.dataset.id = lv.id;
      b.setAttribute("aria-selected", String(lv.id === state.level.id));
      b.innerHTML = `${esc(lv.name)}<span class="ct">${n ? n + " pits" : "–"}</span>`;
      b.addEventListener("click", () => go(state.layout.id, lv.id));
      box.appendChild(b);
    }
  }

  // ---------- plan drawing ----------
  const imgCache = {};
  function loadImage(lv) {
    if (!imgCache[lv.id]) imgCache[lv.id] = new Promise((res) => { const im = new Image(); im.onload = im.onerror = () => res(); im.src = lv.image; });
    return imgCache[lv.id];
  }

  function textFits(t, size, room) { return t.length * size * 0.56 <= room; }

  function renderPlan() {
    const lv = state.level, lay = state.layout, d = lay.levels[lv.id] || {};
    for (const g of [gZones, gKc, gPits, gLabels]) g.textContent = "";
    overlays.textContent = ""; state.captions = [];
    tip.hidden = true;

    loading.hidden = false;
    img.removeAttribute("href");
    loadImage(lv).then(() => {
      if (state.level !== lv) return;
      img.setAttribute("href", lv.image);
      loading.hidden = true;
    });
    img.setAttribute("x", lv.x0); img.setAttribute("y", lv.y0);
    img.setAttribute("width", lv.x1 - lv.x0); img.setAttribute("height", lv.y1 - lv.y0);
    img.setAttribute("preserveAspectRatio", "none");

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
    for (const c of d.captions || []) {
      const div = document.createElement("div");
      div.className = "cap" + (/empty/i.test(c.lines[1] || "") ? " empty" : "");
      div.innerHTML = `${esc(c.lines[0])}<small>${esc(c.lines.slice(1).join(" "))}</small>`;
      overlays.appendChild(div);
      state.captions.push({ el: div, x: c.x, y: c.y });
    }
    const msg = d.note || (!d.pits || !d.pits.length ? "No pits on this level in this layout." : "");
    note.hidden = !msg; note.textContent = msg;
    fit();
  }

  // ---------- view: pan and zoom ----------
  const size = () => ({ W: stage.clientWidth || 1, H: stage.clientHeight || 1 });
  function fitScale() {
    const lv = state.level, { W, H } = size();
    return Math.max(0.05, Math.min((W - 24) / (lv.x1 - lv.x0), (H - 24) / (lv.y1 - lv.y0)));
  }
  function apply() {
    const { W, H } = size(), v = state.view;
    state.size = { W, H };
    svg.setAttribute("viewBox", `${v.x} ${v.y} ${W / v.s} ${H / v.s}`);
    svg.classList.toggle("far", v.s < 5);
    svg.classList.toggle("mid", v.s >= 5 && v.s < 12);
    for (const c of state.captions) {
      c.el.style.left = (c.x - v.x) * v.s + "px";
      c.el.style.top = (c.y - v.y) * v.s + "px";
    }
    // scale bar: a round length between 50 and 160 px
    const steps = [1, 2, 5, 10, 20, 50, 100, 200];
    const m = steps.find((x) => x * v.s >= 50) || 200;
    $("#scalebar i").style.width = m * v.s + "px";
    $("#scalebar span").textContent = `${m} m`;
  }
  function setView(x, y, s) {
    const f = fitScale();
    s = Math.max(f * 0.6, Math.min(80, s));
    state.view = { x, y, s }; apply();
  }
  function fit() {
    const lv = state.level, { W, H } = size(), s = fitScale();
    state.touched = false;
    setView(lv.x0 - (W / s - (lv.x1 - lv.x0)) / 2, lv.y0 - (H / s - (lv.y1 - lv.y0)) / 2, s);
  }
  function zoomAt(px, py, factor) {
    state.touched = true;
    const v = state.view, wx = v.x + px / v.s, wy = v.y + py / v.s;
    const s = Math.max(fitScale() * 0.6, Math.min(80, v.s * factor));
    setView(wx - px / s, wy - py / s, s);
  }
  const local = (e) => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    const [px, py] = local(e);
    zoomAt(px, py, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
  }, { passive: false });

  const ptrs = new Map();
  let pinch = null, moved = 0;
  svg.addEventListener("pointerdown", (e) => {
    svg.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, local(e));
    moved = 0;
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
    }
    svg.classList.add("dragging");
  });
  svg.addEventListener("pointermove", (e) => {
    const p = local(e);
    if (!ptrs.has(e.pointerId)) { hover(e, p); return; }
    const prev = ptrs.get(e.pointerId);
    ptrs.set(e.pointerId, p);
    if (ptrs.size === 1) {
      const v = state.view;
      state.touched = true;
      moved += Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1]);
      setView(v.x - (p[0] - prev[0]) / v.s, v.y - (p[1] - prev[1]) / v.s, v.s);
      if (moved > 4) tip.hidden = true;
    } else if (ptrs.size === 2 && pinch) {
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const v = state.view;
      setView(v.x - (m[0] - pinch.m[0]) / v.s, v.y - (m[1] - pinch.m[1]) / v.s, v.s);
      zoomAt(m[0], m[1], d / pinch.d);
      pinch = { d, m }; moved = 99;
    }
  });
  const up = (e) => {
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = null;
    if (!ptrs.size) svg.classList.remove("dragging");
    if (moved < 5 && e.type === "pointerup") showPit(e, local(e));
  };
  svg.addEventListener("pointerup", up);
  svg.addEventListener("pointercancel", up);
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") tip.hidden = true; });
  svg.addEventListener("dblclick", (e) => { const [px, py] = local(e); zoomAt(px, py, 2); });
  svg.addEventListener("keydown", (e) => {
    const { W, H } = size(), v = state.view, k = e.key, step = 60 / v.s;
    if (k === "+" || k === "=") zoomAt(W / 2, H / 2, 1.4);
    else if (k === "-" || k === "_") zoomAt(W / 2, H / 2, 1 / 1.4);
    else if (k === "0") fit();
    else if (k === "ArrowLeft") setView(v.x - step, v.y, v.s);
    else if (k === "ArrowRight") setView(v.x + step, v.y, v.s);
    else if (k === "ArrowUp") setView(v.x, v.y - step, v.s);
    else if (k === "ArrowDown") setView(v.x, v.y + step, v.s);
    else return;
    e.preventDefault();
  });
  $("#zoomIn").addEventListener("click", () => { const { W, H } = size(); zoomAt(W / 2, H / 2, 1.5); });
  $("#zoomOut").addEventListener("click", () => { const { W, H } = size(); zoomAt(W / 2, H / 2, 1 / 1.5); });
  $("#zoomFit").addEventListener("click", fit);

  new ResizeObserver(() => {
    if (!state.level) return;
    const prev = state.size, { W, H } = size(), v = state.view;
    // first real size, or the stage was hidden: fit the plan; otherwise keep the same centre
    if (!prev || prev.W < 80 || prev.H < 80 || !state.touched) { fit(); return; }
    const cx = v.x + prev.W / 2 / v.s, cy = v.y + prev.H / 2 / v.s;
    setView(cx - W / 2 / v.s, cy - H / 2 / v.s, v.s);
  }).observe(stage);

  // ---------- pit tooltip ----------
  function pitText(g) {
    const a = state.layout.areas[+g.dataset.a];
    return `Pit ${g.dataset.n}${a ? " · " + a.name : ""}`;
  }
  let lit = null;
  function light(g) { if (lit) lit.classList.remove("on"); lit = g; if (g) g.classList.add("on"); }
  function hover(e, p) {
    if (e.pointerType !== "mouse") return;
    const g = e.target.closest && e.target.closest(".pit");
    if (!g) { tip.hidden = true; return; }
    tip.textContent = pitText(g); tip.style.left = p[0] + "px"; tip.style.top = p[1] + "px"; tip.hidden = false;
  }
  function showPit(e, p) {
    const g = e.target.closest && e.target.closest(".pit");
    if (!g) { light(null); if (e.pointerType !== "mouse") tip.hidden = true; return; }
    light(g);
    tip.textContent = pitText(g); tip.style.left = p[0] + "px"; tip.style.top = p[1] + "px"; tip.hidden = false;
  }

  // ---------- layers ----------
  document.querySelectorAll("#layers input").forEach((cb) => {
    cb.addEventListener("change", () => svg.classList.toggle("hide-" + cb.dataset.layer, !cb.checked));
  });

  // ---------- routing: #<layout>/<level> ----------
  function go(layoutId, levelId) {
    const lay = LAYOUTS.find((l) => l.id === layoutId) || LAYOUTS[0];
    let lid = levelId;
    if (!lid || !levelById(lid)) {
      // default to the level holding the most pits
      lid = [...LEVELS].sort((a, b) => pitsOn(lay, b.id) - pitsOn(lay, a.id))[0].id;
    }
    const h = `#${lay.id}/${lid}`;
    if (location.hash !== h) history.replaceState(null, "", h);
    show(lay, levelById(lid));
  }
  function show(lay, lv) {
    const layoutChanged = state.layout !== lay;
    state.layout = lay; state.level = lv;
    if (layoutChanged) renderDetail();
    renderTabs();
    renderPlan();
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
  // preload the other levels' plans in the background
  setTimeout(() => LEVELS.forEach(loadImage), 1500);
})();
