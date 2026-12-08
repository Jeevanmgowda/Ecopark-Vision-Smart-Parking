/* Tiny dependency-free SVG charts (works offline, e.g. on a Raspberry Pi kiosk). */
(function () {
  const NS = "http://www.w3.org/2000/svg";
  const tip = () => document.getElementById("tooltip");

  function el(name, attrs, parent) {
    const n = document.createElementNS(NS, name);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }

  function niceTicks(min, max, count) {
    const span = max - min || 1;
    const step0 = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= count) || step0;
    const ticks = [];
    for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(+v.toFixed(10));
    return ticks;
  }

  function showTip(evt, html) {
    const t = tip();
    t.innerHTML = html;
    t.classList.remove("hidden");
    const r = t.getBoundingClientRect();
    let x = evt.clientX + 14, y = evt.clientY + 14;
    if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - 14;
    if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - 14;
    t.style.left = x + "px";
    t.style.top = y + "px";
  }
  function hideTip() { tip().classList.add("hidden"); }

  /**
   * lineChart(container, {series:[{name,color,dash,points:[[x,y],...]}], yMin, yMax, yFmt, xFmt, emptyText})
   */
  function lineChart(container, opt) {
    container.innerHTML = "";
    const series = opt.series.filter(s => s.points.length);
    if (!series.length) {
      container.innerHTML = `<div class="empty">${opt.emptyText || "Waiting for data..."}</div>`;
      return;
    }
    if (opt.series.length > 1) {
      const lg = document.createElement("div");
      lg.className = "legend";
      lg.innerHTML = opt.series.map(s =>
        `<span><i class="${s.dash ? "dash" : ""}" style="border-color:${s.color}"></i>${s.name}</span>`).join("");
      container.appendChild(lg);
    }
    const W = container.clientWidth || 600;
    const H = (container.clientHeight || 260) - (opt.series.length > 1 ? 22 : 0);
    const m = { l: 46, r: 14, t: 10, b: 26 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opt.label || "line chart" }, container);
    const xs = series.flatMap(s => s.points.map(p => p[0]));
    let x0 = Math.min(...xs), x1 = Math.max(...xs);
    if (x1 === x0) x1 = x0 + 1;
    const ys = series.flatMap(s => s.points.map(p => p[1]));
    const y0 = opt.yMin != null ? opt.yMin : Math.min(0, ...ys);
    let y1 = opt.yMax != null ? opt.yMax : Math.max(...ys) * 1.1;
    if (y1 <= y0) y1 = y0 + 1;
    const X = v => m.l + (v - x0) / (x1 - x0) * (W - m.l - m.r);
    const Y = v => H - m.b - (v - y0) / (y1 - y0) * (H - m.t - m.b);
    const g = el("g", { class: "grid" }, svg);
    const ax = el("g", { class: "axis" }, svg);
    for (const t of niceTicks(y0, y1, 5)) {
      el("line", { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t) }, g);
      const tx = el("text", { x: m.l - 8, y: Y(t) + 4, "text-anchor": "end" }, ax);
      tx.textContent = (opt.yFmt || String)(t);
    }
    el("line", { class: "baseline", x1: m.l, x2: W - m.r, y1: Y(y0), y2: Y(y0) }, svg);
    const nx = Math.max(2, Math.floor((W - m.l - m.r) / 110));
    for (let i = 0; i <= nx; i++) {
      const v = x0 + (x1 - x0) * i / nx;
      const tx = el("text", { x: X(v), y: H - 6, "text-anchor": i === 0 ? "start" : i === nx ? "end" : "middle" }, ax);
      tx.textContent = (opt.xFmt || (v => v.toFixed(1)))(v);
    }
    for (const s of series) {
      const d = s.points.map((p, i) => (i ? "L" : "M") + X(p[0]).toFixed(1) + "," + Y(p[1]).toFixed(1)).join("");
      el("path", { d, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round",
        "stroke-linecap": "round", "stroke-dasharray": s.dash ? "5 4" : "none" }, svg);
      const last = s.points[s.points.length - 1];
      el("circle", { cx: X(last[0]), cy: Y(last[1]), r: 4, fill: s.color, stroke: "#ffffff", "stroke-width": 2 }, svg);
    }
    // hover: crosshair + tooltip listing every series' nearest value
    const cross = el("line", { class: "crosshair", y1: m.t, y2: H - m.b, visibility: "hidden" }, svg);
    const dots = series.map(s => el("circle", { r: 4, fill: s.color, stroke: "#ffffff", "stroke-width": 2, visibility: "hidden" }, svg));
    const hit = el("rect", { x: m.l, y: 0, width: W - m.l - m.r, height: H, fill: "transparent" }, svg);
    hit.addEventListener("mousemove", evt => {
      const r = svg.getBoundingClientRect();
      const px = (evt.clientX - r.left) * (W / r.width);
      const xv = x0 + (px - m.l) / (W - m.l - m.r) * (x1 - x0);
      cross.setAttribute("x1", px); cross.setAttribute("x2", px); cross.setAttribute("visibility", "visible");
      let title = (opt.xFmt || (v => v.toFixed(1)))(xv);
      const rows = series.map((s, i) => {
        let best = s.points[0];
        for (const p of s.points) if (Math.abs(p[0] - xv) < Math.abs(best[0] - xv)) best = p;
        dots[i].setAttribute("cx", X(best[0])); dots[i].setAttribute("cy", Y(best[1]));
        dots[i].setAttribute("visibility", "visible");
        if (i === 0 && best[2]) title = best[2];
        return `<div class="t-row"><span><i style="background:${s.color}"></i>${s.name}</span><b>${(opt.yFmt || String)(best[1])}</b></div>`;
      });
      showTip(evt, `<div class="t-title">${title}</div>${rows.join("")}`);
    });
    hit.addEventListener("mouseleave", () => {
      cross.setAttribute("visibility", "hidden");
      dots.forEach(d => d.setAttribute("visibility", "hidden"));
      hideTip();
    });
  }

  /** hbars(container, [{name, value (0..1), detail}], {fmt, max}) */
  function hbars(container, rows, opt) {
    opt = opt || {};
    if (!rows.length) { container.innerHTML = `<div class="empty">${opt.emptyText || "No data yet"}</div>`; return; }
    const max = opt.max || Math.max(...rows.map(r => r.value), 1e-9);
    const min = opt.min || 0;
    container.innerHTML = rows.map((r, i) => {
      const w = Math.max(0, Math.min(1, (r.value - min) / (max - min))) * 100;
      return `<div class="hbar" data-i="${i}"><span class="name" title="${r.name}">${r.name}</span>` +
        `<div class="track"><div class="fill" style="width:${w.toFixed(1)}%"></div></div>` +
        `<span class="val">${(opt.fmt || (v => v.toFixed(3)))(r.value)}</span></div>`;
    }).join("");
    container.querySelectorAll(".hbar").forEach(n => {
      const r = rows[+n.dataset.i];
      n.addEventListener("mousemove", e => showTip(e, `<div class="t-title">${r.name}</div>` +
        `<div class="t-row"><span>Value</span><b>${(opt.fmt || (v => v.toFixed(3)))(r.value)}</b></div>` +
        (r.detail ? `<div class="t-row"><span>${r.detail}</span></div>` : "")));
      n.addEventListener("mouseleave", hideTip);
    });
  }

  window.Charts = { lineChart, hbars, showTip, hideTip };
})();
