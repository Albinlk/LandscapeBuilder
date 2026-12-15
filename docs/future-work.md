# Future work

Recommended next steps, grouped by area. Each has a short code (R1, M2, …) used in the roadmap and the chart. Priority reflects what a concept demo needs before it can support a formal study; effort is a rough estimate for one developer.

[← Back to README](../README.md)

## Roadmap

```mermaid
gantt
    title Suggested order of work
    dateFormat YYYY-MM-DD
    axisFormat %b %Y
    section Foundations
    E1 Tests and CI for the models          :e1, 2026-12-01, 30d
    E5 Licence and contributor guide        :e5, 2026-12-01, 7d
    E3 Self-host libraries, https on LAN    :e3, after e5, 21d
    M5 Real plant water and cost figures    :m5, 2026-12-15, 30d
    section Research readiness
    R2 Ethics approval and PDPA review      :r2, 2027-01-04, 60d
    R4 Expert review of indicators          :r4, 2027-01-18, 45d
    R1 Pilot workshops                      :r1, after r2, 45d
    section Calibration
    M2 Runoff to MSMA                       :m2, 2027-02-01, 30d
    M1 Local heat model                     :m1, after m2, 45d
    M4 Population against the 2020 census   :m4, 2027-02-15, 30d
    section Features
    F5 Tree growth over the years           :f5, 2027-04-01, 30d
    F2 Export plans to GIS                  :f2, 2027-04-15, 21d
    D1 Local plan zoning layer              :d1, 2027-05-01, 45d
    F1 Shared sessions across tablets       :f1, 2027-05-15, 60d
```

```mermaid
quadrantChart
    title Impact against effort
    x-axis Low effort --> High effort
    y-axis Low impact --> High impact
    quadrant-1 Plan carefully
    quadrant-2 Do first
    quadrant-3 Fill in
    quadrant-4 Later
    E1 tests: [0.3, 0.7]
    E5 licence: [0.05, 0.45]
    E3 self-host: [0.25, 0.6]
    R1 pilots: [0.5, 0.95]
    R2 ethics: [0.35, 0.9]
    M2 runoff: [0.3, 0.75]
    M1 heat: [0.6, 0.8]
    M5 plant data: [0.2, 0.55]
    F1 shared: [0.85, 0.75]
    F5 growth: [0.35, 0.6]
    D1 zoning: [0.65, 0.65]
    E7 WebGPU: [0.9, 0.25]
```

## Research and validation

| ID | Recommendation | Why | Priority | Effort |
|---|---|---|---|---|
| R1 | Run pilot workshops with students and residents, recording SUS, engagement and Dream vs Reality changes | The tool's value for participation is untested; pilots show what confuses people and what the study can measure | **High** | 1–2 months |
| R2 | Get ethics approval and review data handling against Malaysia's Personal Data Protection Act 2010 (storage of exports, encryption, retention) | Required before `demo: false`; research data now lives unencrypted in browsers and exported files | **High** | 1–2 months, mostly waiting |
| R3 | Compare RealTerra with a control method, such as a paper board or a Block by Block-style Minecraft session | Shows whether real data and live indicators change what people design, which is the research question | Medium | Part of study design |
| R4 | Have landscape architects and planners review each indicator for face validity | Makes the numbers defensible in a write-up, and catches misleading ones early | **High** | 2–4 weeks |

## Models

The current models are linear sketches (see [Models and indicators](models.md)). Each can be brought closer to local practice.

| ID | Recommendation | Why | Priority | Effort |
|---|---|---|---|---|
| M1 | Replace the area-wide heat rule (−0.06 °C per point of canopy) with a per-cell cooling model calibrated on Malaysian urban heat island studies, or the InVEST Urban Cooling model | Heat should vary across the map, and the coefficients should come from local measurements | **High** | 4–6 weeks |
| M2 | Base runoff on MSMA (*Manual Saliran Mesra Alam*, JPS): its runoff coefficients by surface and its design storms for Malaysian rainfall | A fixed 50 mm storm and two runoff shares do not match how Malaysian drainage is designed | **High** | 3–4 weeks |
| M3 | Replace the bathtub flood with JPS flood-prone maps where available, or simple flow routing over the terrain | Bathtub flooding ignores flow, drains and rainfall; flooding is a key local concern | Medium | 4–8 weeks |
| M4 | Calibrate residents and jobs per floor area against the 2020 census by district or mukim | Population drives four of the six scores; floor-area guesses can be far off | Medium | 2–4 weeks |
| M5 | Replace the placeholder plant water use and cost with nursery, council or FRIM figures, and add more native species | The current figures are marked as placeholders | **High** | 2–4 weeks |
| M6 | Check commuter traffic against any public road counts | The traffic overlay looks authoritative but is uncalibrated | Low | 2–4 weeks |
| M7 | Use tropical carbon rates for tree carbon, from Malaysian allometric studies (FRIM) | The current rates are US urban averages, which undercount fast-growing tropical trees | Medium | 2–3 weeks |
| M8 | Replace the placeholder upkeep rates in the 20-year cost with council maintenance contracts | Upkeep is most of a tree's lifetime cost | Medium | 2–4 weeks |

**Done (November 2026):** walking distances along streets and paths, a "Who is left out" view of the worst-off fifth of residents, ranges on heat and runoff, tree carbon, habitat links, a 20-year cost, an ⓘ explanation on every score, and a ±20% test of the main guesses. See [Models and indicators](models.md).

## Data

| ID | Recommendation | Why | Priority | Effort |
|---|---|---|---|---|
| D1 | Add local plan zoning (Rancangan Tempatan, PLANMalaysia GIS) as a layer, and use it in Reality checks | Lets a Reality round test designs against what the plan actually allows | Medium | 4–6 weeks, depends on data access |
| D2 | Fill missing building heights from Overture Maps buildings, or LiDAR where councils publish it | Many Malaysian buildings in OpenStreetMap have no height or levels, so they get guessed | Medium | 2–3 weeks |
| D3 | Import council tree inventories where they exist | Real trees, species and sizes would make canopy figures far better than rule-placed trees | Low | Depends on access |
| D4 | Offline place packs: save a place's downloads to one file and load it without internet | Workshops in places with weak internet, and repeatable sessions on identical data | Medium | 2 weeks |

## Features

| ID | Recommendation | Why | Priority | Effort |
|---|---|---|---|---|
| F1 | Shared sessions: several tablets edit one world, with a live facilitator dashboard | Group design now happens one tablet at a time; sharing matches how workshops run | Medium | 2–3 months |
| F2 | Export plans as GeoJSON for GIS, with bricks, plantings and covers in real coordinates | Lets planners take workshop results into their own tools | Medium | 2–3 weeks |
| F3 | Accessibility and languages: keyboard use of every tool, colour-blind-safe overlays, larger text option; Chinese and Tamil | Broader participation in a multilingual country | Medium | 4–6 weeks |
| F4 | Street-level walk-through for presenting designs | Residents judge places from the street, not from above | Low | 3–4 weeks |
| F5 | Tree growth over time: show plantings at planting, 5, 10 and 20 years, with canopy and cooling for each | Landscape benefits take years; people should see what they choose today becomes | **High** | 3–4 weeks |
| F6 | Shaded walking routes at a chosen hour, between home, school, shops and stops | Thermal comfort on foot is a concrete everyday outcome of greening | Low | 3–4 weeks |

## Engineering

| ID | Recommendation | Why | Priority | Effort |
|---|---|---|---|---|
| E1 | Automated tests for the models (planner scores, greening, missions, plan save and load) and a GitHub Actions check | There are no tests; any change to a model can silently change study results | **High** | 3–4 weeks |
| E2 | Split `main.js` (about 3,800 lines) into modules per tool and panel | Easier for others to read and change | Medium | 2–3 weeks |
| E3 | Self-host Leaflet and the remaining CDN libraries, and serve the LAN over https (for example with mkcert or Caddy) | Workshops would not depend on CDNs, and tablets get the Cache API instead of the IndexedDB fallback | **High** | 1–2 weeks |
| E4 | Make it an installable web app with a service worker | Opens offline once installed; pairs with D4 | Low | 1–2 weeks |
| E5 | ~~Add a licence and a short contributor guide~~ **Done** (December 2026): MIT licence, `CONTRIBUTING.md`, `SECURITY.md` and `THIRD_PARTY_NOTICES.md` | Others may now legally reuse and contribute to the code | — | — |
| E6 | ~~Publish a public demo over https~~ **Done** (November 2026): https://albinlk.github.io/LandscapeBuilder/ | Easier sharings and participants; https enables caching everywhere | — | — |
| E7 | Move to three.js's WebGPU renderer when it matures | Faster on new devices, but every custom shader would need rewriting in its shading language | Low | Weeks |

## Not recommended

| Idea | Why not |
|---|---|
| Rebuilding in Godot or Unreal | Better graphics only as installed desktop apps; their web builds are heavier and look no better, and every tool and data loader would be rewritten |
| Temporal anti-aliasing (TAA) | Swaying trees, grass, rain and clouds would smear; 4× multisampling already smooths edges |
