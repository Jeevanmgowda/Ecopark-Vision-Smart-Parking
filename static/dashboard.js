/* EcoPark Vision - operator console */
(function () {
  const $ = id => document.getElementById(id);
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const C = { s1: css("--series-1"), s2: css("--series-2"), s3: css("--series-3") };
  const TITLES = { overview: "Overview", live: "Live view", analytics: "Analytics", sustainability: "Sustainability",
    models: "Detection models", settings: "Settings" };
  const MODEL_NAMES = { threshold: "Pixel threshold", hog_svm: "HOG + SVM", cnn: "CNN", ensemble: "Ensemble" };
  let S = null, page = "overview", lastCharts = 0, firstState = true, tariffLoaded = false;

  const money = v => (S ? S.business.tariff.currency_symbol : "") + Math.round(v).toLocaleString();
  const pct = v => Math.round(v * 100) + "%";
  const pct1 = v => (v * 100).toFixed(1) + "%";
  const kg = v => v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  const dur = m => m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m` : `${Math.round(m)} min`;
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  async function api(url, body) {
    const r = await fetch(url, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (r.status === 401) { location.href = "/login"; throw new Error("auth"); }
    return r.json();
  }
  const control = b => api("/api/control", b).then(r => { if (r.message && r.message !== "ok") srcMsg(r.message); return r; });
  const srcMsg = t => { $("srcMsg").textContent = t; };

  // ------------------------------------------------------------ routing
  function show(p) {
    if (!TITLES[p]) p = "overview";
    page = p;
    document.querySelectorAll(".page").forEach(s => s.classList.toggle("hidden", s.id !== "page-" + p));
    document.querySelectorAll(".sb-nav a").forEach(a => a.classList.toggle("active", a.dataset.page === p));
    $("pageTitle").textContent = TITLES[p];
    // only the visible page holds an MJPEG connection
    document.querySelectorAll("img[data-feed]").forEach(img => {
      const on = !img.closest(".page").classList.contains("hidden");
      if (on && !img.src) img.src = "/video_feed";
      if (!on && img.src) img.removeAttribute("src");
    });
    if (p === "models") loadMetrics();
    if (p === "settings") loadTariff();
    if (p === "live") loadSources();
    lastCharts = 0;
    if (S) renderAll(S);
  }
  window.addEventListener("hashchange", () => show(location.hash.slice(1)));

  // ------------------------------------------------------------ clock
  setInterval(() => {
    $("clock").textContent = new Date().toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }, 1000);

  // ------------------------------------------------------------ live state
  function connect() {
    const es = new EventSource("/events");
    es.onmessage = e => { try { onState(JSON.parse(e.data)); } catch (err) { console.error(err); } };
    es.onerror = () => {
      $("livePill").className = "live-pill bad"; $("liveText").textContent = "Offline";
      fetch("/api/me").then(r => { if (r.status === 401) location.href = "/login"; }).catch(() => {});
    };
  }

  function onState(st) {
    const b = $("initBanner");
    if (st.status !== "running" || !st.source) {
      b.classList.remove("hidden"); b.textContent = "Starting system… " + (st.status_msg || "");
      return;
    }
    b.classList.toggle("hidden", !st.status_msg || st.status_msg.startsWith("Error") === false);
    b.textContent = st.status_msg || "";
    S = st;
    renderAll(st);
    firstState = false;
  }

  function renderAll(st) {
    const live = $("livePill");
    live.className = "live-pill " + (st.paused ? "" : "ok");
    $("liveText").textContent = st.paused ? "Paused" : "Live";
    $("srcName").textContent = `${st.source.name} · ${st.clock}`;
    renderSigns(st.sign);
    if (page === "overview") { renderKPIs(st); renderAlerts(st.alerts); renderBays(st, "baymapOv"); renderEvents(st.events); }
    if (page === "live") { renderBays(st, "baymap"); renderLiveSide(st); }
    if (page === "sustainability") renderSustain(st);
    if (page === "settings") renderSettings(st);
    if (page === "models") renderTraining(st.training);
    if (Date.now() - lastCharts > 3000) renderCharts();
  }

  function renderKPIs(st) {
    const b = st.business, e = st.emissions;
    $("kFree").textContent = st.free;
    $("kTotal").textContent = "/ " + st.total;
    const m = $("kMeter"), r = st.total ? st.free / st.total : 0;
    m.style.width = (r * 100) + "%";
    m.className = st.free === 0 ? "none" : r < 0.15 ? "low" : "";
    $("kOcc").textContent = pct(st.occupancy);
    const f = st.forecast && st.forecast["30"];
    $("kOccSub").textContent = f != null ? `${pct(f)} expected in 30 min` : "";
    $("kRev").textContent = money(b.revenue_today);
    $("kRevSub").textContent = `+${money(b.revenue_accrued)} from parked vehicles`;
    $("kVeh").textContent = b.entries_today;
    $("kVehSub").textContent = `${b.sessions_today} exits · ${b.parked_now} parked`;
    $("kStay").textContent = b.sessions_today ? dur(b.avg_stay_min) : "—";
    $("kStaySub").textContent = `Turnover ${b.turnover.toFixed(1)}× per bay`;
    $("kCo2").textContent = kg(e.co2_kg_saved) + " kg";
    $("kCo2Sub").innerHTML = e.co2_kg_unguided > 0 ? `<span class="up">−${e.reduction_pct.toFixed(0)}%</span> search emissions` : "—";
  }

  function renderSigns(sign) {
    if (!sign) return;
    document.querySelectorAll("[data-led]").forEach(l => {
      l.className = "led " + sign.status;
      l.querySelector(".led-1").textContent = sign.line1;
      l.querySelector(".led-2").textContent = sign.line2;
    });
  }

  const ICON = { critical: "i-x", serious: "i-alert", warning: "i-alert", ok: "i-ok" };
  function renderAlerts(alerts) {
    const a = alerts && alerts.length ? alerts : [{ level: "ok", text: "All systems normal" }];
    $("alertCount").textContent = alerts.length;
    $("alertCount").className = "badge" + (alerts.length ? " on" : "");
    $("alerts").innerHTML = a.map(x => `<li class="${x.level}"><svg><use href="#${ICON[x.level]}"/></svg>${esc(x.text)}</li>`).join("");
  }

  function renderBays(st, id) {
    const box = $(id);
    const rec = st.recommended ? st.recommended.index : -1;
    if (id === "baymapOv") $("bayLegend").textContent = `${st.free} free · ${st.total - st.free} occupied`;
    else $("bayCount").textContent = `${st.total} bays`;
    if (st.needs_layout) { box.innerHTML = `<div class="empty">No bays configured</div>`; return; }
    box.innerHTML = st.slots.map((s, i) =>
      `<div class="bay ${s.occupied ? "occ" : "free"}${i === rec ? " rec" : ""}" data-i="${i}">${esc(s.id)}<small>${s.occupied ? "Occupied" : "Free"}</small></div>`).join("");
    box.querySelectorAll(".bay").forEach(n => {
      const s = st.slots[+n.dataset.i];
      n.addEventListener("mousemove", ev => Charts.showTip(ev, `<div class="t-title">Bay ${esc(s.id)} · ${s.occupied ? "occupied" : "free"}</div>` +
        Object.entries(s.probs).map(([m, p]) => `<div class="t-row"><span>${MODEL_NAMES[m]}</span><b>${pct(p)}</b></div>`).join("")));
      n.addEventListener("mouseleave", Charts.hideTip);
    });
  }

  function renderEvents(evts) {
    const label = { arrive: "Entry", depart: "Exit", turned_away: "Turned away" };
    $("events").innerHTML = evts.slice().reverse().slice(0, 15).map(e =>
      `<tr><td>${esc(e.clock)}</td><td><span class="ev ${esc(e.kind)}">${label[e.kind] || esc(e.kind)}</span></td><td>${esc(e.slot) || "—"}</td><td class="muted">${esc(e.detail)}</td></tr>`).join("")
      || `<tr><td colspan="4" class="muted">No activity yet</td></tr>`;
  }

  function renderLiveSide(st) {
    $("layoutChip").textContent = `Bays: ${st.layout_mode}`;
    $("fpsChip").textContent = `${st.fps} fps`;
    $("methodChip").textContent = MODEL_NAMES[st.method];
    const kind = st.source.key.startsWith("webcam") ? "webcam" : st.source.kind;
    document.querySelectorAll(".seg").forEach(b => b.classList.toggle("active", b.dataset.src === kind));
    const meth = $("method");
    [...meth.options].forEach(o => o.disabled = !st.methods_available.includes(o.value));
    if (document.activeElement !== meth) meth.value = st.method;
    if (document.activeElement !== $("sens")) { $("sens").value = st.sensitivity; $("sensOut").textContent = (+st.sensitivity).toFixed(2); }
  }

  function renderSustain(st) {
    const e = st.emissions;
    $("sCo2").textContent = kg(e.co2_kg_saved) + " kg";
    $("sCo2Sub").textContent = `${e.reduction_pct.toFixed(0)}% lower than unguided searching`;
    $("sMin").textContent = Math.max(0, e.search_min_unguided - e.search_min_guided).toFixed(0) + " min";
    $("sMinSub").textContent = `${e.cars} vehicles guided · ${e.turned_away_saved} kept out when full`;
    $("sFuel").textContent = e.fuel_l_saved.toFixed(2) + " L";
    $("sFuelSub").textContent = `${e.currency} ${Math.round(e.money_saved).toLocaleString()} for drivers`;
  }

  function renderSettings(st) {
    $("simCard").classList.toggle("hidden", st.source.kind !== "sim");
    $("pause").textContent = st.paused ? "Resume" : "Pause";
    if (st.sim) {
      $("simClock").textContent = st.clock;
      if (firstState || !document.activeElement || document.activeElement.type !== "range") {
        $("arr").value = st.sim.arrival_multiplier; $("arrOut").textContent = st.sim.arrival_multiplier.toFixed(1) + "×";
        $("spd").value = st.sim.seconds_per_frame; $("spdOut").textContent = st.sim.seconds_per_frame + " s/frame";
      }
    }
    if (!tariffLoaded) loadTariff();
  }

  // ------------------------------------------------------------ charts
  function xLabel(x) {
    if (!S) return "";
    if (S.source.kind === "sim") {
      const h = x % 24;
      return `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.floor((h % 1) * 60)).padStart(2, "0")}`;
    }
    return new Date(x * 3600 * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  async function renderCharts() {
    if (!S || !["overview", "analytics", "sustainability"].includes(page)) return;
    lastCharts = Date.now();
    let h;
    try { h = await api("/api/history"); } catch (e) { return; }
    const occ = { label: "Occupancy", yMin: 0, yMax: 1, yFmt: pct, xFmt: xLabel,
      series: [{ name: "Actual", color: C.s1, points: h.map(r => [r.x, r.occ, r.label]) },
               { name: "Forecast +30 min", color: C.s1, dash: true, points: h.filter(r => r.f30 != null).map(r => [r.f30_x, r.f30]) }] };
    if (page === "overview") Charts.lineChart($("chOccOv"), occ);
    if (page === "analytics") {
      Charts.lineChart($("chOcc"), occ);
      const fc = S.forecast || {};
      $("fcRow").innerHTML = ["15", "30", "60"].filter(k => fc[k] != null).map(k =>
        `<div class="fc"><span>In ${k} min</span><b>${pct(fc[k])}</b><span>≈ ${Math.max(0, Math.round((1 - fc[k]) * S.total))} free</span></div>`).join("");
      const b = S.business;
      Charts.lineChart($("chRev"), { label: "Revenue", yMin: 0, xFmt: xLabel, yFmt: v => money(v),
        series: [{ name: "Revenue", color: C.s1, points: h.filter(r => r.revenue != null).map(r => [r.x, r.revenue, r.label]) }] });
      $("revTotal").textContent = `${money(b.revenue_today)} · ${b.day}`;
      $("bizStats").innerHTML = [
        ["Peak occupancy", pct(b.peak_occupancy)], ["Sessions", b.sessions_today],
        ["Avg. stay", b.sessions_today ? dur(b.avg_stay_min) : "—"], ["Avg. ticket", b.sessions_today ? money(b.revenue_today / b.sessions_today) : "—"],
      ].map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`).join("");
      $("sessions").innerHTML = b.recent.map(s => `<tr><td>${esc(s.slot)}</td><td class="num">${dur(s.stay_min)}</td><td class="num">${money(s.fee)}</td></tr>`).join("")
        || `<tr><td colspan="3" class="muted">No completed sessions yet</td></tr>`;
      const rows = ["ensemble", "cnn", "hog_svm", "threshold"].filter(m => S.accuracy[m]).map(m => ({
        name: MODEL_NAMES[m], value: S.accuracy[m].accuracy,
        detail: `precision ${pct1(S.accuracy[m].precision)} · recall ${pct1(S.accuracy[m].recall)}` }));
      Charts.hbars($("chMethods"), rows, { fmt: pct1, max: 1, emptyText: "Not available for this source" });
      renderCM(S.accuracy[S.method]);
    }
    if (page === "sustainability") {
      Charts.lineChart($("chCo2"), { label: "CO2", yMin: 0, xFmt: xLabel, yFmt: v => v.toFixed(v < 10 ? 1 : 0) + " kg",
        series: [{ name: "Without guidance", color: C.s2, points: h.map(r => [r.x, r.co2_unguided, r.label]) },
                 { name: "With guidance", color: C.s3, points: h.map(r => [r.x, r.co2_guided, r.label]) }] });
    }
  }

  function renderCM(a) {
    if (!a) { $("cm").innerHTML = ""; return; }
    const tot = a.tp + a.fp + a.tn + a.fn;
    const ramp = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#1b64be"];
    const cell = (v, ok) => {
      const sh = v / Math.max(1, tot);
      const bg = ok ? ramp[Math.min(4, Math.floor(sh * 10))] : (v ? "#fbe3e3" : "#f3f4f6");
      return `<div class="c" style="background:${bg};color:${ok && sh > .3 ? "#fff" : "#191919"}"><b>${v.toLocaleString()}</b>${pct1(sh)}</div>`;
    };
    $("cm").innerHTML = `<div class="h"></div><div class="h">Pred. free</div><div class="h">Pred. occupied</div>` +
      `<div class="h">Free</div>${cell(a.tn, true)}${cell(a.fp, false)}<div class="h">Occupied</div>${cell(a.fn, false)}${cell(a.tp, true)}`;
  }

  // ------------------------------------------------------------ live controls
  $("method").addEventListener("change", e => control({ method: e.target.value }));
  $("sens").addEventListener("input", e => { $("sensOut").textContent = (+e.target.value).toFixed(2); });
  $("sens").addEventListener("change", e => control({ sensitivity: +e.target.value }));
  $("hough").addEventListener("click", () => control({ recalibrate: true }));

  async function loadSources() {
    const s = await api("/api/sources");
    $("videoSelect").innerHTML = s.videos.map(v => `<option>${esc(v)}</option>`).join("") || `<option value="">No recordings</option>`;
    const lots = Object.entries(s.pklot);
    $("lotSelect").innerHTML = lots.map(([k, n]) => `<option value="${k}">PKLot ${k} · ${n} images</option>`).join("") || `<option value="">No dataset downloaded</option>`;
    $("playDataset").disabled = !lots.length;
  }
  document.querySelectorAll(".seg").forEach(b => b.addEventListener("click", () => {
    const k = b.dataset.src;
    ["video", "dataset", "webcam"].forEach(x => $("src" + x[0].toUpperCase() + x.slice(1)).classList.toggle("hidden", k !== x));
    if (k === "sim") setSource({ kind: "sim" });
  }));
  async function setSource(spec) {
    srcMsg("Connecting…");
    const r = await api("/api/source", spec);
    srcMsg(r.message);
    firstState = true;
  }
  $("playVideo").addEventListener("click", () => { const f = $("videoSelect").value; if (f) setSource({ kind: "video", file: f }); });
  $("playUrl").addEventListener("click", () => { const u = $("streamUrl").value.trim(); if (u) setSource({ kind: "url", url: u }); });
  $("playDataset").addEventListener("click", () => setSource({ kind: "dataset", lot: $("lotSelect").value }));
  $("playWebcam").addEventListener("click", () => setSource({ kind: "webcam", index: +$("camIndex").value }));
  $("videoFile").addEventListener("change", e => {
    const f = e.target.files[0];
    if (!f) return;
    const fd = new FormData(); fd.append("video", f);
    const xhr = new XMLHttpRequest();
    $("uploadProg").classList.remove("hidden");
    xhr.upload.onprogress = ev => { if (ev.lengthComputable) $("uploadProg").firstElementChild.style.width = (ev.loaded / ev.total * 100) + "%"; };
    xhr.onload = () => { $("uploadProg").classList.add("hidden"); try { srcMsg(JSON.parse(xhr.responseText).message); loadSources(); } catch (err) { srcMsg("Upload failed"); } };
    xhr.onerror = () => { $("uploadProg").classList.add("hidden"); srcMsg("Upload failed"); };
    srcMsg("Uploading " + f.name + "…");
    xhr.open("POST", "/api/upload"); xhr.send(fd);
  });

  // ------------------------------------------------------------ settings
  $("arr").addEventListener("input", e => { $("arrOut").textContent = (+e.target.value).toFixed(1) + "×"; });
  $("arr").addEventListener("change", e => control({ arrival_multiplier: +e.target.value }));
  $("spd").addEventListener("input", e => { $("spdOut").textContent = e.target.value + " s/frame"; });
  $("spd").addEventListener("change", e => control({ seconds_per_frame: +e.target.value }));
  $("hour").addEventListener("input", e => { const v = +e.target.value; $("hourOut").textContent = v < 0 ? "Auto" : `${String(Math.floor(v)).padStart(2, "0")}:${v % 1 ? "30" : "00"}`; });
  $("hour").addEventListener("change", e => control({ hour_override: +e.target.value < 0 ? "auto" : +e.target.value }));
  $("pause").addEventListener("click", () => control({ paused: !(S && S.paused) }));
  $("reset").addEventListener("click", () => control({ reset: true }));

  function loadTariff() {
    if (!S) return;
    const t = S.business.tariff, f = $("tariffForm");
    document.querySelectorAll("[data-cur]").forEach(n => n.textContent = t.currency_symbol);
    ["first_hour", "per_additional_hour", "daily_max", "grace_minutes"].forEach(k => f.elements[k].value = t[k]);
    tariffLoaded = true;
  }
  $("tariffForm").addEventListener("submit", async e => {
    e.preventDefault();
    const f = e.target, t = {};
    ["first_hour", "per_additional_hour", "daily_max", "grace_minutes"].forEach(k => t[k] = +f.elements[k].value);
    await control({ tariff: t });
    $("tariffMsg").className = "msg good"; $("tariffMsg").textContent = "Tariff saved";
  });
  $("pwForm").addEventListener("submit", async e => {
    e.preventDefault();
    const f = e.target, m = $("pwMsg");
    if (f.elements.new.value !== f.elements.confirm.value) { m.className = "msg err"; m.textContent = "Passwords do not match"; return; }
    const r = await fetch("/api/account/password", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ current: f.elements.current.value, new: f.elements.new.value }) }).then(x => x.json());
    m.className = "msg " + (r.ok ? "good" : "err"); m.textContent = r.message;
    if (r.ok) f.reset();
  });

  // ------------------------------------------------------------ models
  async function loadMetrics() {
    const m = await api("/api/metrics");
    if (!m.models) { $("modelTable").innerHTML = `<tr><td class="muted">No trained models</td></tr>`; return; }
    const d = m.dataset;
    $("dsSummary").textContent = `· ${d.total.toLocaleString()} images · test sites: ${d.test_groups.join(", ")} · ${m.created}`;
    const order = ["ensemble", "cnn", "hog_svm", "threshold"].filter(k => m.models[k]);
    const best = order.slice().sort((a, b) => m.models[b].accuracy - m.models[a].accuracy)[0];
    $("modelTable").innerHTML = `<thead><tr><th>Model</th><th class="num">Accuracy</th><th class="num">Precision</th><th class="num">Recall</th><th class="num">F1</th><th class="num">Latency / bay</th></tr></thead><tbody>` +
      order.map(k => { const r = m.models[k]; return `<tr class="${k === best ? "best" : ""}"><td>${MODEL_NAMES[k]}</td><td class="num">${pct1(r.accuracy)}</td>` +
        `<td class="num">${pct1(r.precision)}</td><td class="num">${pct1(r.recall)}</td><td class="num">${r.f1.toFixed(3)}</td>` +
        `<td class="num">${r.ms_per_slot != null ? r.ms_per_slot.toFixed(2) + " ms" : "—"}</td></tr>`; }).join("") + "</tbody>";
    const pick = m.models.ensemble || m.models[best];
    const rows = o => Object.entries(o || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ name: k, value: v }));
    Charts.hbars($("chGroups"), rows(pick.per_group), { fmt: pct1, max: 1 });
    Charts.hbars($("chWeather"), rows(pick.per_weather), { fmt: pct1, max: 1 });
  }
  $("retrain").addEventListener("click", () => api("/api/retrain", {}));
  $("reloadModels").addEventListener("click", async () => { await api("/api/reload_models", {}); loadMetrics(); });
  let wasTraining = false;
  function renderTraining(t) {
    if (!t) return;
    $("trainLog").classList.remove("hidden");
    $("trainLog").textContent = t.log.slice(-12).join("\n");
    $("retrain").disabled = t.running;
    if (wasTraining && !t.running) loadMetrics();
    wasTraining = t.running;
  }

  // ------------------------------------------------------------ sustainability basis
  $("assump").innerHTML = [
    ["Unguided search", "t₀ / (1 − occupancy), t₀ 45 s, max 15 min"],
    ["Guided drive", "3 m/s, entrance → bay"],
    ["Crawl fuel use", "1.5 L/h"],
    ["CO₂ factor", "2.31 kg/L petrol · 2.68 kg/L diesel"],
    ["Fleet mix", "70% petrol · 30% diesel"],
    ["Misguidance", "+60 s re-search"],
  ].map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join("");

  // ------------------------------------------------------------ bay editor
  const ed = { slots: [], cur: [], entrance: null, img: null, mode: "bay" };
  const cv = $("edCanvas"), ctx = cv.getContext("2d");
  $("openEditor").addEventListener("click", async () => {
    const lay = await api("/api/layout");
    ed.slots = lay.slots.map(s => ({ id: s.id, poly: s.poly.map(p => [p[0], p[1]]) }));
    ed.entrance = lay.entrance; ed.cur = []; ed.mode = "bay";
    const img = new Image();
    img.onload = () => { ed.img = img; cv.width = img.width; cv.height = img.height; drawEd(); };
    img.src = "/api/snapshot.jpg?t=" + Date.now();
    $("editor").classList.remove("hidden");
  });
  $("edClose").addEventListener("click", () => $("editor").classList.add("hidden"));
  function drawEd() {
    if (!ed.img) return;
    ctx.drawImage(ed.img, 0, 0);
    ctx.lineWidth = 2; ctx.font = "bold 13px system-ui";
    ed.slots.forEach(s => {
      ctx.strokeStyle = "#0aac23"; ctx.fillStyle = "rgba(10,172,35,.18)";
      ctx.beginPath(); s.poly.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); ctx.fill(); ctx.stroke();
      const cx = s.poly.reduce((a, p) => a + p[0], 0) / s.poly.length, cy = s.poly.reduce((a, p) => a + p[1], 0) / s.poly.length;
      ctx.fillStyle = "#fff"; ctx.fillText(s.id, cx - 10, cy + 4);
    });
    ctx.strokeStyle = ctx.fillStyle = "#fbb315";
    ctx.beginPath(); ed.cur.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
    ed.cur.forEach(p => { ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 7); ctx.fill(); });
    if (ed.entrance) {
      ctx.fillStyle = "#257de0"; ctx.beginPath(); ctx.arc(ed.entrance[0], ed.entrance[1], 9, 0, 7); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.fillText("ENTRY", ed.entrance[0] + 12, ed.entrance[1] + 4);
    }
  }
  cv.addEventListener("click", e => {
    const r = cv.getBoundingClientRect();
    const p = [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height].map(Math.round);
    if (ed.mode === "entrance") { ed.entrance = p; ed.mode = "bay"; $("edInfo").textContent = "Entrance set"; drawEd(); return; }
    ed.cur.push(p);
    if (ed.cur.length === 4) { ed.slots.push({ id: "S" + (ed.slots.length + 1), poly: ed.cur }); ed.cur = []; }
    drawEd();
  });
  $("edEntrance").addEventListener("click", () => { ed.mode = "entrance"; $("edInfo").textContent = "Click the entrance"; });
  $("edUndo").addEventListener("click", () => { if (ed.cur.length) ed.cur.pop(); else ed.slots.pop(); drawEd(); });
  $("edClear").addEventListener("click", () => { ed.slots = []; ed.cur = []; drawEd(); });
  $("edAuto").addEventListener("click", async () => {
    const r = await api("/api/hough");
    $("edInfo").textContent = r.slots.length ? `${r.slots.length} bays detected` : "No bay lines found";
    if (r.slots.length) ed.slots = r.slots;
    drawEd();
  });
  $("edSave").addEventListener("click", async () => {
    const r = await api("/api/layout", { slots: ed.slots, entrance: ed.entrance });
    $("edInfo").textContent = r.message;
    setTimeout(() => $("editor").classList.add("hidden"), 500);
  });

  window.addEventListener("resize", () => { lastCharts = 0; });
  show(location.hash.slice(1) || "overview");
  connect();
})();
