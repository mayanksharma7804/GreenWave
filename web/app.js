/* GreenWave dashboard: replays simulation traces produced by `greenwave export`. */
(() => {
  "use strict";

  const ORDER = ["none", "geofence", "greenwave", "manual", "attack"];
  const TAB_LABEL = {
    none: "Today (no pre-emption)",
    geofence: "250 m geofence",
    greenwave: "GreenWave",
    manual: "Police-run corridor",
    attack: "GreenWave under attack",
  };
  // Colours live in style.css as tokens; the canvas and the map read them from there.
  const SERIES = { none: "--series-none", geofence: "--series-geofence", greenwave: "--series-greenwave", manual: "--series-manual", attack: "--series-greenwave" };
  const DASH = { none: [], geofence: [6, 4], greenwave: [], manual: [2, 3] };

  // Opens paused mid-trip (the ambulance past J2, J3 held) so the replay shows its state before Play.
  const OPEN_AT = 175;
  const state = { data: null, corridor: null, bench: null, attacks: null, key: "greenwave", t: OPEN_AT, playing: false, started: false, demand: "heavy" };
  const $ = (id) => document.getElementById(id);
  const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

  let map, routeLine, trailLine, ambMarker, jMarkers = [], jRings = [], tdChart, paretoChart, lastFrame = 0;

  // ---------- tokens ----------
  const rootStyle = getComputedStyle(document.documentElement);
  const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgbCache = {};
  // Resolve a CSS token (OKLCH in the stylesheet) to rgba() so Chart.js and Leaflet can use it.
  function tok(name, alpha = 1) {
    if (!rgbCache[name]) {
      const v = rootStyle.getPropertyValue(name).trim();
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = "rgb(128, 128, 128)";
      if (v) probe.fillStyle = v;
      probe.fillRect(0, 0, 1, 1);
      rgbCache[name] = Array.from(probe.getImageData(0, 0, 1, 1).data.slice(0, 3));
    }
    const [r, g, b] = rgbCache[name];
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const LAMP = () => ({ G: tok("--signal-go"), Y: tok("--signal-amber"), R: tok("--signal-stop") });
  const FONT = () => rootStyle.getPropertyValue("--font-body").trim() || "system-ui, sans-serif";

  async function load() {
    const get = (f) => fetch(`data/${f}`).then((r) => (r.ok ? r.json() : null));
    const [corridor, scen, bench, attacks] = await Promise.all([
      get("corridor.json"), get("scenarios.json"), get("benchmark.json"), get("attacks.json"),
    ]);
    if (!corridor || !scen) throw new Error("corridor.json or scenarios.json is missing");
    state.corridor = corridor;
    state.data = scen;
    state.bench = bench;
    state.attacks = attacks;
    if (document.fonts && document.fonts.ready) await document.fonts.ready.catch(() => {});
    styleCharts();
    buildTabs();
    buildMap();
    buildJunctions();
    buildTdChart();
    selectScenario("greenwave");
    buildBench();
    buildSecurity();
    wirePlayer();
  }

  // ---------- geometry ----------
  function pointAt(s) {
    const pl = state.corridor.polyline;
    s = Math.max(0, Math.min(pl[pl.length - 1][2], s));
    let lo = 0, hi = pl.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pl[mid][2] < s) lo = mid; else hi = mid;
    }
    const a = pl[lo], b = pl[hi];
    const f = b[2] > a[2] ? (s - a[2]) / (b[2] - a[2]) : 0;
    return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];
  }

  // The part of the route the ambulance has already covered.
  function trailTo(s) {
    const out = [];
    for (const p of state.corridor.polyline) {
      if (p[2] >= s) break;
      out.push([p[0], p[1]]);
    }
    out.push(pointAt(s));
    return out;
  }

  // ---------- tabs & player ----------
  function buildTabs() {
    const el = $("tabs");
    ORDER.forEach((k) => {
      if (!state.data.scenarios[k]) return;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tab" + (k === "attack" ? " attack" : "");
      b.textContent = TAB_LABEL[k];
      b.dataset.key = k;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-controls", "console-panel");
      b.onclick = () => selectScenario(k);
      el.appendChild(b);
    });
    // Arrow keys move between scenarios, as in any tab list.
    el.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      const tabs = [...el.querySelectorAll(".tab")];
      const i = tabs.findIndex((b) => b.dataset.key === state.key);
      const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      e.preventDefault();
      selectScenario(tabs[next].dataset.key);
      tabs[next].focus();
    });
  }

  function selectScenario(key) {
    state.key = key;
    document.querySelectorAll(".tab").forEach((b) => {
      const on = b.dataset.key === key;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    const tr = state.data.scenarios[key].trace;
    const scrub = $("scrub");
    scrub.min = tr.t[0];
    scrub.max = tr.t[tr.t.length - 1];
    if (state.t > +scrub.max) state.t = tr.t[0];
    renderKpis();
    highlightTd();
    renderFrame(true);
  }

  function setPlaying(on) {
    state.playing = on;
    const btn = $("play");
    btn.classList.toggle("is-playing", on);
    btn.setAttribute("aria-label", on ? "Pause" : "Play");
  }

  function wirePlayer() {
    const btn = $("play");
    btn.onclick = () => {
      const tr = state.data.scenarios[state.key].trace;
      setPlaying(!state.playing);
      // The first Play runs the trip from dispatch; later ones resume where it paused.
      if (state.playing && (!state.started || state.t >= tr.t[tr.t.length - 1])) state.t = tr.t[0];
      state.started = true;
      lastFrame = performance.now();
      if (state.playing) requestAnimationFrame(tick);
    };
    $("scrub").oninput = (e) => {
      state.started = true;
      state.t = +e.target.value;
      renderFrame(true);
    };
  }

  function tick(now) {
    if (!state.playing) return;
    const dt = (now - lastFrame) / 1000;
    lastFrame = now;
    const tr = state.data.scenarios[state.key].trace;
    state.t += dt * +$("speed").value;
    if (state.t >= tr.t[tr.t.length - 1]) {
      state.t = tr.t[tr.t.length - 1];
      setPlaying(false);
    }
    renderFrame(false);
    if (state.playing) requestAnimationFrame(tick);
  }

  // ---------- map ----------
  function buildMap() {
    const c = state.corridor;
    map = L.map("map", { zoomControl: true, attributionControl: true, scrollWheelZoom: false, zoomSnap: 0.25 });
    // CARTO's raster basemaps need a key since September 2026 (web/config.js); without one, OpenStreetMap tiles stand in.
    const osm = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
    const cartoKey = String((window.GREENWAVE_CONFIG || {}).cartoKey || "").trim();
    const credit = $("tileCredit");
    if (cartoKey) {
      L.tileLayer(`https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(cartoKey)}`, {
        attribution: `${osm} &copy; <a href="https://carto.com/attributions">CARTO</a>`,
        subdomains: "abcd",
        maxZoom: 19,
      }).addTo(map);
    } else {
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: osm, maxZoom: 19, className: "tiles-osm" }).addTo(map);
      if (credit) credit.innerHTML = 'Map tiles © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors.';
    }
    const latlngs = c.polyline.map((p) => [p[0], p[1]]);
    L.polyline(latlngs, { color: tok("--color-map"), weight: 10, opacity: 0.9 }).addTo(map);
    routeLine = L.polyline(latlngs, { color: tok("--series-geofence"), weight: 3, opacity: 0.9 }).addTo(map);
    trailLine = L.polyline([], { color: tok("--color-accent"), weight: 4, opacity: 1 }).addTo(map);
    map.fitBounds(routeLine.getBounds(), { padding: [40, 40] });
    setTimeout(() => { map.invalidateSize(); map.fitBounds(routeLine.getBounds(), { padding: [40, 40] }); }, 150);
    let fitTimer;
    const refit = () => { map.invalidateSize(); map.fitBounds(routeLine.getBounds(), { padding: [28, 28] }); };
    window.addEventListener("resize", () => { clearTimeout(fitTimer); fitTimer = setTimeout(refit, 120); });
    window.greenwave = { map, focusJunctions: () => map.fitBounds(L.latLngBounds(c.junctions.map((j) => [j.lat, j.lon])).pad(0.6)) };

    const icon = (cls, size) => L.divIcon({ className: "mk", html: `<span class="${cls}"></span>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
    const o = c.origin, d = c.destination;
    L.marker([o.lat, o.lon], { icon: icon("mk-start", 14), keyboard: false }).addTo(map).bindTooltip("Start: " + o.name);
    L.marker([d.lat, d.lon], { icon: icon("mk-hosp", 22), keyboard: false }).addTo(map).bindTooltip(d.name, { permanent: false });

    c.junctions.forEach((j) => {
      const ring = L.circleMarker([j.lat, j.lon], { radius: 14, color: tok("--color-ink"), weight: 2, fill: false, opacity: 0 }).addTo(map);
      const m = L.circleMarker([j.lat, j.lon], { radius: 7, color: tok("--color-map"), weight: 2, fillColor: LAMP().R, fillOpacity: 1 })
        .addTo(map)
        .bindTooltip(`${j.id}: ${j.name}`, { direction: "top" });
      L.tooltip({ permanent: true, direction: "right", className: "jlabel", offset: [12, 0] })
        .setLatLng([j.lat, j.lon]).setContent(j.id).addTo(map);
      jMarkers.push(m);
      jRings.push(ring);
    });
    ambMarker = L.marker(latlngs[0], { icon: icon("mk-amb", 22), zIndexOffset: 1000, keyboard: false, title: "Ambulance" }).addTo(map);
  }

  function buildJunctions() {
    const el = $("junctions");
    state.corridor.junctions.forEach((j, i) => {
      const d = document.createElement("div");
      d.className = "jn";
      d.id = `jn${i}`;
      const street = j.cross_street ?? j.cross ?? "";
      d.innerHTML = `<div class="id">${escapeHtml(j.id)}</div><div class="name">${escapeHtml(street)}</div>
        <div class="lights"><span class="lamp" title="GT Road"></span><span class="lamp" title="Side street"></span></div>
        <div class="q">– / –</div>`;
      el.appendChild(d);
    });
  }

  // ---------- frame rendering ----------
  function renderFrame(force) {
    const sc = state.data.scenarios[state.key];
    const tr = sc.trace;
    const idx = Math.max(0, Math.min(tr.t.length - 1, Math.round(state.t - tr.t[0])));
    const t = tr.t[idx];
    const scrub = $("scrub");
    scrub.value = state.t;
    const span = +scrub.max - +scrub.min;
    scrub.style.setProperty("--p", `${span > 0 ? ((state.t - +scrub.min) / span) * 100 : 0}%`);
    $("clock").textContent = t < 0 ? `t = ${t} s` : `t = ${fmtTime(t)}`;

    const s = tr.amb_s[idx];
    ambMarker.setOpacity(s === null ? 0.35 : 1);
    ambMarker.setLatLng(pointAt(s === null ? 0 : s));
    trailLine.setLatLngs(s === null || s <= 0 ? [] : trailTo(s));

    const lamp = LAMP();
    const sig = tr.sig[idx], q = tr.q[idx], hold = tr.hold[idx];
    state.corridor.junctions.forEach((j, i) => {
      const main = sig[2 * i], cross = sig[2 * i + 1];
      jMarkers[i].setStyle({ fillColor: lamp[main] });
      jRings[i].setStyle({ opacity: hold[i] === "1" ? 1 : 0 });
      const card = $(`jn${i}`);
      card.classList.toggle("held", hold[i] === "1");
      const lamps = card.querySelectorAll(".lamp");
      lamps[0].className = "lamp " + main;
      lamps[1].className = "lamp " + cross;
      card.querySelector(".q").textContent = `${q[i][0]} / ${q[i][1]}`;
    });

    renderLog(sc.events, t);
    if (tdChart) {
      tdChart.$cursor = t;
      tdChart.draw();
    }
  }

  let lastLogKey = "";
  function renderLog(events, t) {
    const shown = events.filter((e) => e.t <= t);
    const key = state.key + ":" + shown.length;
    if (key === lastLogKey) return;
    lastLogKey = key;
    const el = $("log");
    el.innerHTML = "";
    shown.slice(-60).reverse().forEach((e) => {
      const li = document.createElement("li");
      li.className = e.type;
      const j = e.j ? `<b class="j">${escapeHtml(e.j)}</b>` : "";
      li.innerHTML = `<span class="t">${e.t < 0 ? e.t + " s" : fmtTime(e.t)}</span><span>${j}${escapeHtml(e.msg)}</span>`;
      el.appendChild(li);
    });
    if (!shown.length) el.innerHTML = '<li class="release">Waiting for dispatch…</li>';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  // ---------- KPIs ----------
  function renderKpis() {
    const sc = state.data.scenarios;
    const k = sc[state.key].kpi, base = sc.none.kpi;
    const extra = k.other_delay_veh_h - base.other_delay_veh_h;
    const isBase = state.key === "none";
    // [label, value, unit, note, good]
    const cards = [
      ["Ambulance trip", fmtTime(k.amb_time_s), "", isBase ? "baseline" : `${delta(k.amb_time_s - base.amb_time_s, "s")} vs today`, isBase ? null : k.amb_time_s <= base.amb_time_s],
      ["Delay at signals", k.signal_delay_s.toFixed(0), "s", `empty-road trip ${fmtTime(k.amb_time_s - k.signal_delay_s)}`, null],
      ["Stops / queues met", `${k.stops}`, "", isBase ? "baseline" : `${delta(k.stops - base.stops, "")} vs today`, isBase ? null : k.stops <= base.stops],
      ["Delay added to others", isBase ? "0" : `${extra >= 0 ? "+" : "−"}${Math.abs(extra).toFixed(1)}`, "veh·h", isBase ? "baseline" : "all other vehicles, trip + 5 min", isBase ? null : extra <= 0.5],
    ];
    if (state.key === "attack") {
      cards[3] = ["Forged / replayed greens", `${sc.attack.attack_accepted ?? 0}`, "", "attack requests accepted (same run as GreenWave)", true];
    }
    $("kpis").innerHTML = cards
      .map(([l, v, u, d, good]) => `<div class="kpi"><p class="kpi__label">${l}</p><p class="kpi__value">${v}${u ? `<span class="u">&#8239;${u}</span>` : ""}</p><p class="kpi__note ${good === null ? "" : good ? "good" : "bad"}">${d}</p></div>`)
      .join("");
  }
  const delta = (x, unit) => `${x > 0 ? "+" : x < 0 ? "−" : "±"}${Math.abs(x).toFixed(0)}${unit ? " " + unit : ""}`;

  // ---------- chart styling ----------
  function styleCharts() {
    Chart.defaults.font.family = FONT();
    Chart.defaults.font.size = 12;
    Chart.defaults.font.weight = 300;
    Chart.defaults.color = tok("--color-muted");
    Chart.defaults.borderColor = tok("--color-rule");
    const tt = Chart.defaults.plugins.tooltip;
    tt.backgroundColor = tok("--color-paper-3");
    tt.borderColor = tok("--color-rule-2");
    tt.borderWidth = 1;
    tt.titleColor = tok("--color-ink");
    tt.bodyColor = tok("--color-ink-2");
    tt.titleFont = { weight: 400 };
    tt.padding = 10;
    tt.cornerRadius = 4;
    tt.boxPadding = 4;
    tt.usePointStyle = true;
    const lg = Chart.defaults.plugins.legend;
    lg.align = "start";
    lg.labels.color = tok("--color-ink-2");
    lg.labels.boxWidth = 18;
    lg.labels.padding = 16;
    lg.display = false;
  }

  // Series keys are HTML, so dashed and dotted lines are keyed exactly as drawn (swatches in style.css).
  // Scatter keys show the marker each point is drawn with.
  const MARKS = {
    star: '<svg class="mark-key mark-key--greenwave" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1v10M1.7 3.5l8.6 5M1.7 8.5l8.6-5" /></svg>',
    dot: (k) => `<svg class="mark-key mark-key--${k}" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4" /></svg>`,
    diamond: (k) => `<svg class="mark-key mark-key--${k}" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5L10.5 6 6 10.5 1.5 6z" /></svg>`,
  };
  function renderKey(id, keys, marks = {}) {
    const el = $(id);
    if (el) el.innerHTML = keys.map((k) => `<li>${marks[k] || `<span class="sw sw--${k}" aria-hidden="true"></span>`}${k === "fixed" ? "Fixed-radius geofence" : TAB_LABEL[k]}</li>`).join("");
  }

  const axis = (text, extra = {}) => ({
    title: { display: true, text, color: tok("--color-muted"), font: { size: 12 } },
    grid: { color: tok("--color-rule") },
    border: { color: tok("--color-rule-2") },
    ticks: { color: tok("--color-muted"), font: { size: 11 } },
    ...extra,
  });

  // ---------- time–distance chart ----------
  function buildTdChart() {
    const sc = state.data.scenarios;
    const js = state.corridor.junctions;
    const datasets = ["none", "geofence", "greenwave", "manual"].map((k) => {
      const tr = sc[k].trace;
      const pts = [];
      for (let i = 0; i < tr.t.length; i++) {
        if (tr.t[i] < 0 || tr.amb_s[i] === null) continue;
        pts.push({ x: tr.t[i], y: tr.amb_s[i] / 1000 });
        if (tr.amb_s[i] >= state.corridor.length_m - 1) break;
      }
      return { label: TAB_LABEL[k], key: k, data: pts, borderColor: tok(SERIES[k]), backgroundColor: tok(SERIES[k]), borderDash: DASH[k], borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, showLine: true, tension: 0 };
    });
    const overlay = {
      id: "overlay",
      afterDatasetsDraw(chart) {
        const { ctx, chartArea: a, scales } = chart;
        ctx.save();
        ctx.setLineDash([3, 4]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = tok("--color-rule-2");
        ctx.fillStyle = tok("--color-muted");
        ctx.font = `400 11px ${FONT()}`;
        ctx.textAlign = "right";
        js.forEach((j) => {
          const y = scales.y.getPixelForValue(j.s / 1000);
          ctx.beginPath();
          ctx.moveTo(a.left, y);
          ctx.lineTo(a.right, y);
          ctx.stroke();
          ctx.fillText(j.id, a.right - 4, y - 5);
        });
        if (chart.$cursor !== undefined && chart.$cursor >= 0) {
          const x = scales.x.getPixelForValue(chart.$cursor);
          ctx.setLineDash([]);
          ctx.strokeStyle = tok("--color-ink", 0.55);
          ctx.beginPath();
          ctx.moveTo(x, a.top);
          ctx.lineTo(x, a.bottom);
          ctx.stroke();
        }
        ctx.restore();
      },
    };
    tdChart = new Chart($("tdChart"), {
      type: "scatter",
      data: { datasets },
      options: {
        animation: false,
        maintainAspectRatio: false,
        interaction: { mode: "nearest", intersect: false },
        scales: {
          x: axis("time since dispatch (s)", { min: 0 }),
          y: axis("distance along route (km)", { min: 1.6, max: state.corridor.length_m / 1000, ticks: { color: tok("--color-muted"), font: { size: 11 }, stepSize: 0.5, includeBounds: false } }),
        },
        plugins: {
          tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y.toFixed(2)} km at ${c.parsed.x} s` } },
        },
      },
      plugins: [overlay],
    });
    renderKey("tdKey", ["greenwave", "none", "geofence", "manual"]);
  }

  function highlightTd() {
    if (!tdChart) return;
    const focus = state.key === "attack" ? "greenwave" : state.key;
    tdChart.data.datasets.forEach((d) => {
      const on = d.key === focus;
      d.borderWidth = on ? 3.5 : 1.5;
      d.borderColor = tok(SERIES[d.key], on ? 1 : 0.55);
      d.order = on ? 0 : 1;
    });
    tdChart.update("none");
  }

  // ---------- benchmark ----------
  function buildBench() {
    if (!state.bench) return;
    document.querySelectorAll("#demandSeg button").forEach((b) => {
      b.onclick = () => {
        state.demand = b.dataset.d;
        document.querySelectorAll("#demandSeg button").forEach((x) => {
          x.classList.toggle("on", x === b);
          x.setAttribute("aria-pressed", String(x === b));
        });
        renderBench();
      };
    });
    renderBench();
  }

  function renderBench() {
    const d = state.demand, B = state.bench, S = B.summary[d];
    $("benchNote").textContent = `${B.seeds} paired runs per strategy: every strategy faces exactly the same random traffic in each run. “Delay at signals” = trip time minus the empty-road time. “Delay added to others” = queueing delay of every other vehicle on the corridor during the trip and the 5 minutes after, compared with the same traffic and no pre-emption.`;

    const rows = ["none", "geofence", "greenwave", "manual"].map((k) => {
      const m = S[k];
      const ex = k === "none" ? "baseline" : `${m.extra_delay_others_veh_h >= 0 ? "+" : ""}${m.extra_delay_others_veh_h.toFixed(2)} <small>[${m.extra_delay_others_ci95.map((x) => x.toFixed(2)).join(", ")}]</small>`;
      return `<tr class="${k === "greenwave" ? "hl" : ""}"><td><span class="sw sw--${k}" aria-hidden="true"></span>${TAB_LABEL[k]}</td><td class="num" data-label="Delay at signals [95% CI]">${m.signal_delay_mean_s.toFixed(1)} s <small>[${m.signal_delay_ci95.join(", ")}]</small></td><td class="num" data-label="Delay added to others (veh·h)">${ex}</td>
        <td class="num" data-label="Trip">${m.amb_time_mean_s.toFixed(0)} s</td><td class="num" data-label="Trip p90">${m.amb_time_p90_s.toFixed(0)} s</td><td class="num" data-label="Stops">${m.stops_mean.toFixed(2)}</td></tr>`;
    });
    $("benchTable").className = "stack";
    $("benchTable").innerHTML = `<thead><tr><th>Strategy</th><th class="num">Delay at signals [95% CI]</th><th class="num">Delay added to others (veh·h) [95% CI]</th><th class="num">Trip</th><th class="num">Trip p90</th><th class="num">Stops</th></tr></thead><tbody>${rows.join("")}</tbody>`;

    // pareto
    const pts = (k) => [{ x: S[k].signal_delay_mean_s, y: k === "none" ? 0 : S[k].extra_delay_others_veh_h }];
    const geo = [{ r: 250, x: S.geofence.signal_delay_mean_s, y: S.geofence.extra_delay_others_veh_h }];
    Object.entries(B.sensitivity).forEach(([label, v]) => {
      const m = label.match(/^(\w+), geofence radius (\d+) m$/);
      if (m && m[1] === d) geo.push({ r: +m[2], x: v.geofence.signal_delay_mean_s, y: v.geofence.extra_delay_others_veh_h });
    });
    geo.sort((a, b) => a.r - b.r);
    const ds = [
      { label: "Fixed-radius geofence", data: geo, borderColor: tok(SERIES.geofence), backgroundColor: tok(SERIES.geofence), showLine: true, pointRadius: 4, borderWidth: 1.5, borderDash: [5, 4] },
      { label: TAB_LABEL.greenwave, data: pts("greenwave"), backgroundColor: tok(SERIES.greenwave), borderColor: tok(SERIES.greenwave), pointRadius: 10, pointHoverRadius: 11, pointStyle: "star", borderWidth: 2 },
      { label: TAB_LABEL.none, data: pts("none"), backgroundColor: tok(SERIES.none), borderColor: tok(SERIES.none), pointRadius: 6 },
      { label: TAB_LABEL.manual, data: pts("manual"), backgroundColor: tok(SERIES.manual), borderColor: tok(SERIES.manual), pointRadius: 7, pointStyle: "rectRot" },
    ];
    if (paretoChart) paretoChart.destroy();
    paretoChart = new Chart($("paretoChart"), {
      type: "scatter",
      data: { datasets: ds },
      options: {
        animation: false,
        maintainAspectRatio: false,
        scales: {
          x: axis("ambulance delay at signals (s), lower is better", { min: 0 }),
          y: axis("delay added to others (veh·h), lower is better"),
        },
        plugins: {
          tooltip: { callbacks: { label: (c) => `${c.dataset.label}${c.raw.r ? " " + c.raw.r + " m" : ""}: ${c.parsed.x.toFixed(1)} s, ${c.parsed.y >= 0 ? "+" : ""}${c.parsed.y.toFixed(2)} veh·h` } },
        },
      },
      plugins: [{
        id: "labels",
        afterDatasetsDraw(chart) {
          const { ctx } = chart;
          const meta = chart.getDatasetMeta(0);
          ctx.save();
          ctx.fillStyle = tok("--color-muted");
          ctx.font = `400 11px ${FONT()}`;
          // Keep a radius label clear of the GreenWave star when the two points nearly meet.
          const star = chart.getDatasetMeta(1).data[0];
          meta.data.forEach((p, i) => {
            const near = star && Math.hypot(p.x - star.x, p.y - star.y) < 48;
            ctx.textAlign = near ? "right" : "left";
            ctx.fillText(`${geo[i].r} m`, p.x + (near ? -8 : 7), p.y + (near ? 4 : -7));
          });
          ctx.restore();
        },
      }],
    });
    renderKey("paretoKey", ["fixed", "greenwave", "none", "manual"], { greenwave: MARKS.star, none: MARKS.dot("none"), manual: MARKS.diamond("manual") });
    renderFindings();
  }

  function renderFindings() {
    const B = state.bench.summary;
    const h = B.heavy, p = B.peak;
    const pct = (a, b) => Math.round((1 - b / a) * 100);
    const items = [
      `Today, signals add <b>${h.none.signal_delay_mean_s.toFixed(0)} s</b> to this 4.2 km trip in heavy traffic (p90 trip ${h.none.amb_time_p90_s.toFixed(0)} s). With GreenWave the delay drops to <b>${h.greenwave.signal_delay_mean_s.toFixed(0)} s</b> (−${pct(h.none.signal_delay_mean_s, h.greenwave.signal_delay_mean_s)}%), and at peak from ${p.none.signal_delay_mean_s.toFixed(0)} s to ${p.greenwave.signal_delay_mean_s.toFixed(0)} s (−${pct(p.none.signal_delay_mean_s, p.greenwave.signal_delay_mean_s)}%).`,
      `A police-run corridor (every signal held from dispatch) is fastest, but costs everyone else about <b>${h.manual.extra_delay_others_veh_h.toFixed(0)} vehicle-hours</b> per trip. GreenWave adds ${h.greenwave.extra_delay_others_veh_h >= 0 ? "+" : ""}${h.greenwave.extra_delay_others_veh_h.toFixed(1)} in heavy traffic and saves time for others at peak (${p.greenwave.extra_delay_others_veh_h.toFixed(1)}), because GT Road traffic travelling with the ambulance gets the green too.`,
      `The ~250 m radius used by deployed systems is too short when queues are long: in heavy traffic the ambulance still loses ${h.geofence.signal_delay_mean_s.toFixed(0)} s, and the late, abrupt switches add <b>${h.geofence.extra_delay_others_veh_h.toFixed(1)} veh·h</b> for others, ${(h.geofence.extra_delay_others_veh_h / Math.max(0.1, h.greenwave.extra_delay_others_veh_h)).toFixed(1)}× GreenWave’s.`,
      `Honest caveat: a much larger fixed radius (600 to 800 m) performs about as well as GreenWave in this model. The lesson is “switch early enough to clear the queue”. GreenWave gets there without tuning a radius per junction and time of day; its real difference is that every request is authenticated (below).`,
    ];
    $("findings").innerHTML = items.map((x) => `<li><p>${x}</p></li>`).join("");
  }

  // ---------- security ----------
  function buildSecurity() {
    const A = state.attacks;
    if (!A) return;
    $("secNote").innerHTML = `A real ambulance drove the corridor in ${A.seeds} runs (5 m GPS noise, up to 0.9 s network delay) while attackers tried each technique. Legitimate requests accepted: <b class="ok">${A.legit.accepted}/${A.legit.requests} (${(100 * A.legit.acceptance_rate).toFixed(2)}%)</b>. Verification: median ${A.verify_latency_us.median.toFixed(0)} µs per request in pure Python.`;
    const rows = Object.entries(A.attacks).map(([name, a]) => {
      const reasons = Object.entries(a.reasons).sort((x, y) => y[1] - x[1]).map(([r, n]) => `${r.replaceAll("_", " ")} (${n})`).join(", ");
      const residual = a.expected.startsWith("accept");
      const flood = name.startsWith("A11");
      const cls = residual ? "warn" : flood ? "ok" : a.accepted === 0 ? "ok" : "bad";
      return `<tr><td>${name}</td><td class="wrap" data-label="What the attacker does">${a.description}</td><td class="num ${cls}" data-label="Accepted">${a.accepted}/${a.attempts}</td><td class="wrap" data-label="Rejected because">${reasons}</td><td class="wrap" data-label="Expected">${a.expected}</td></tr>`;
    });
    $("secTable").classList.add("stack");
    $("secTable").innerHTML = `<thead><tr><th>Attack</th><th>What the attacker does</th><th class="num">Accepted</th><th>Rejected because</th><th>Expected</th></tr></thead><tbody>${rows.join("")}</tbody>`;
  }

  load().catch((e) => {
    const log = $("log");
    if (log) log.innerHTML = '<li class="attack">The corridor data did not load.</li>';
    document.body.insertAdjacentHTML("afterbegin", `<p class="load-error" role="alert">Could not load data files: ${escapeHtml(e.message)}. Run <code>greenwave export</code> and serve the <code>web/</code> folder.</p>`);
    console.error(e);
  });
})();
