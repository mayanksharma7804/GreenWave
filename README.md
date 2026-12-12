<div align="center">

# 🚦 GreenWave

**Secure, queue-aware green corridors for ambulances, simulated on a real Ghaziabad corridor.**

[![CI](https://github.com/mayanksharma7804/GreenWave/actions/workflows/ci.yml/badge.svg)](https://github.com/mayanksharma7804/GreenWave/actions/workflows/ci.yml)
![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)
![Ed25519](https://img.shields.io/badge/auth-Ed25519-22c55e)
![Data](https://img.shields.io/badge/map%20data-OpenStreetMap-7EBC6F?logo=openstreetmap&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue)

[**Live dashboard ↗**](https://mayanksharma7804.github.io/GreenWave/) · [Results](results/RESULTS.md) · [Design & threat model](docs/DESIGN.md)

<img src="docs/img/demo.gif" alt="GreenWave dashboard replaying an ambulance trip on GT Road: junctions turn green ahead of the ambulance, held junctions are ringed in white, the route behind the ambulance turns lime, and the event log shows each decision" width="100%">

<sub>An ambulance runs Lal Kuan → District MMG Hospital in heavy traffic. Junctions switch (or hold) green just early enough to clear the queue ahead, then hand the side street its green back.</sub>

</div>

---

## The problem

In most Indian cities a **green corridor** still means traffic police switching every signal on the route by hand. It needs advance notice and a lot of officers, so it happens for **organ transport**. It does not happen for the ordinary 108 ambulance waiting at a red light.

Automating it raises two questions, and today's systems each answer only one of them:

| Question | What exists today | The gap |
|---|---|---|
| **When** should a signal turn green? | The few automated systems in India switch when the ambulance is within a **fixed radius** (about 250 m). | If 30 cars are queued, 250 m is too late. The ambulance arrives before the queue has cleared. |
| **Should the signal trust the request?** | Optical pre-emption emitters have been **spoofed** with cheap hardware (IR LEDs, Flipper Zero, Arduino). | A green-on-request system with weak authentication is a public safety risk. |

**GreenWave answers both.** Every request is cryptographically authenticated and tied to a live 108 dispatch. A signal switches when the ambulance's ETA falls below the time it needs to show green **and** clear the queue in front of it.

## What it does

```
 Ambulance on-board unit                    Junction controller
 ───────────────────────                    ───────────────────
 GPS fix + speed + heading      signed      1. Verify   key · revocation · signature · replay · freshness
 + junction + one-time nonce  ─────────▶       open 108 dispatch · on its route · in range · right approach
 Ed25519, once a second                        physically possible motion · rate limit  →  hash-chained audit log
                                            2. Decide   ETA ≤ time-to-green + queue-flush + margin  →  switch
                                                        or current green would end too soon         →  extend
                                            3. Recover  give the side street its green back once the ambulance passes
```

* **Real corridor.** Lal Kuan → GT Road → District MMG Hospital, Ghaziabad (4.2 km). The route comes from OSRM, and the 5 signalised junctions are taken from OpenStreetMap ([how](data/README.md)).
* **Traffic model.** A 1-second queue simulation: Poisson arrivals in PCU, saturation-flow discharge, platoons travelling between junctions, Webster-timed fixed plans, amber/all-red and minimum greens that are never violated.
* **Four strategies on identical traffic:** today (no pre-emption), a 250 m geofence (what deployed systems do), GreenWave, and a police-run corridor (every signal held from dispatch).
* **Security evaluation:** a real ambulance drives the corridor while attackers try 11 different techniques.
* **Dashboard:** replays the runs on the map with live signal states, queues, the event log, a time–distance diagram and the benchmark.

## Screenshots

<table>
<tr>
<td width="50%"><img src="docs/img/dashboard.png" alt="Control console: map, KPI cards, live junction states and event log"><br><sub><b>Control console:</b> live signal states, queues, which junctions are held, and every decision in the event log.</sub></td>
<td width="50%"><img src="docs/img/attack.png" alt="The same run with an attacker sending forged and replayed requests, all rejected"><br><sub><b>Under attack:</b> forged and replayed requests are rejected in the same run. The ambulance's trip is unchanged.</sub></td>
</tr>
<tr>
<td><img src="docs/img/time-distance.png" alt="Time-distance diagram comparing the four strategies"><br><sub><b>Time–distance diagram:</b> flat segments are the ambulance waiting at a signal. Today's run (the pale line) stalls at J2 and J4.</sub></td>
<td><img src="docs/img/benchmark.png" alt="Benchmark: ambulance delay vs delay added to others, beside what the numbers say"><br><sub><b>Benchmark:</b> GreenWave against fixed-radius geofences of 150–800 m, today, and a police-run corridor.</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/img/security.png" alt="Security evaluation table: eleven attacks and the residual-risk case"><br><sub><b>Security evaluation:</b> what each attack tried and why it was rejected.</sub></td>
</tr>
</table>

## Results

300 paired runs per cell. *Delay at signals* is the trip time minus the empty-road time (337 s). *Delay added to others* is the extra queueing of every other vehicle on the corridor during the trip plus 5 minutes, compared with the same traffic and no pre-emption. Full tables with 95% CIs and sensitivity analysis are in [results/RESULTS.md](results/RESULTS.md).

| Heavy traffic | Delay at signals | Trip p90 | Delay added to others |
|---|---:|---:|---:|
| Today (no pre-emption) | 62.5 s | 439 s | baseline |
| 250 m geofence | 16.5 s | 360 s | +6.11 veh·h |
| **GreenWave** | **12.6 s** | **356 s** | **+0.94 veh·h** |
| Police-run corridor | 1.3 s | 339 s | +13.66 veh·h |

* **Ambulance delay at signals down 80% in heavy traffic** (62.5 → 12.6 s) and **93% at peak** (42.0 → 3.1 s).
* **6.5× less disruption than a 250 m geofence** in heavy traffic, while still getting the ambulance through faster. At peak GreenWave actually *reduces* everyone else's delay (−0.38 veh·h), because GT Road traffic travelling with the ambulance gets the green too.
* **A police-run corridor is the fastest,** but costs about 14 vehicle-hours of other people's time per trip. GreenWave comes within ~11 s of it at 7% of that cost.

**Security:** 0 accepted requests for every rejection-class attack (forged signatures, unknown devices, instant and late replays, tampering, revoked units, cloned units without a dispatch, off-route junctions, clones elsewhere in the city, wrong approach). Flooding is capped at 3 per second. **8,381/8,381 legitimate requests accepted** with GPS noise and network delay. Verification takes about 0.1 ms per request.

### Honest limitations

* **It's a model, not field data.** Demand levels, 1,800 PCU/h/lane saturation flow and how far queued traffic makes way for an ambulance (`yield_frac`) are assumptions. Results hold in direction across the sensitivity runs (`yield_frac` 0.2–0.8, queue-estimate error 0–100%).
* **A big fixed radius does about as well.** In this model a 600–800 m geofence performs on par with GreenWave. The real finding is *trigger early enough to flush the queue*, and the 250 m radius in use is too short. GreenWave gets there without tuning a radius per junction and time of day.
* **Clones can't be fully stopped.** A cloned on-board unit driving *right beside* the real ambulance is accepted. That's residual risk R1, and it's harmless in effect, because the real ambulance is there. Mitigations (secure element, key rotation per shift) are in [docs/DESIGN.md](docs/DESIGN.md).
* **Partial signal coverage.** OpenStreetMap marks only 5 signalised junctions on this route, so real coverage may differ. The extension window (60 s) was tuned on separate seeds (1000–1079), not the reported test seeds.

## Run it

```bash
git clone https://github.com/mayanksharma7804/GreenWave.git && cd GreenWave
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -e ".[dev]"

greenwave run --strategy greenwave --demand heavy --events      # one trip, with the event log
greenwave run --strategy greenwave --attacker                   # forged + replayed requests injected
greenwave all --seeds 300                                       # benchmark + attacks + dashboard data (~3 min)
pytest -q                                                       # 17 tests

python -m http.server -d web 8000                               # dashboard at http://localhost:8000
```

The dashboard is a static site in `web/`. GitHub Pages serves it from this repo (the root `index.html` redirects to `web/`), and `firebase deploy` also works. To regenerate the README screenshots, run `python scripts/capture_screenshots.py` while the dashboard is being served (needs Playwright and ffmpeg).

Map tiles: CARTO's dark basemap needs a free API key since September 2026 ([get one](https://carto.com/basemaps/apikey)). It is set in `web/config.js` as `cartoKey`; left empty, the map falls back to OpenStreetMap tiles.

## Repository layout

```
src/greenwave/
  corridor.py    real route geometry, junction positions and approach bearings
  signals.py     two-phase controller: Webster plan, pre-emption, recovery, safety invariants
  sim.py         queue simulation, ambulance, the four strategies
  security.py    signed requests, key registry, dispatch board, verifier, hash-chained audit log
  attacks.py     11 attacks + residual-risk case against the verifier
  bench.py       paired benchmark + sensitivity analysis (multiprocess)
  export.py      dashboard data + results/RESULTS.md
data/            OSM/OSRM raw exports and the derived corridor (scripts/build_corridor.py)
results/         benchmark.json, attacks.json, RESULTS.md
web/             static dashboard (Leaflet + Chart.js, no build step)
tests/           controller safety, determinism, protocol checks, audit-chain tamper detection
docs/DESIGN.md   model, decision rule, protocol, threat model
docs/img/        README screenshots and demo GIF (scripts/capture_screenshots.py)
scripts/         build_corridor.py (OSM → corridor), capture_screenshots.py
```

## Background

This repo started as a 2-day hackathon prototype (v1, 2025): a static dashboard with sample numbers, built by Shreya (UI/UX), Aastik (AI logic), Harshit (testing) and Mayank (admin & signal setup). v2 rebuilds it around one real problem, with a working engine, real map data and measured results.

| | v1 · hackathon prototype | v2 · GreenWave |
|---|---|---|
| Numbers on screen | hard-coded sample values | computed by the simulation, 300 paired runs |
| Map data | markers at placeholder coordinates | real route and signals from OpenStreetMap |
| Signal logic | none (static UI) | Webster plans, safe pre-emption, recovery |
| Security | none (admin form with no backend) | Ed25519 requests, dispatch binding, audit log, 11-attack evaluation |
| Tests / CI | none | 17 tests, ruff, mypy, CI on Linux + Windows |

<details><summary>v1 screenshot</summary>

![v1 hackathon dashboard](docs/img/v1-hackathon.png)

</details>

The v1 code is preserved on the branch [`v1-hackathon`](https://github.com/mayanksharma7804/GreenWave/tree/v1-hackathon).

## License

MIT. Map data © OpenStreetMap contributors, available under the [ODbL](https://www.openstreetmap.org/copyright).
