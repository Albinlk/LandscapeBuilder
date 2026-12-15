# Architecture

RealTerra is a static web app: one HTML page, one stylesheet and 27 ES modules in `js/`, with three.js and Leaflet loaded from CDNs through an import map. There is no build step and no back end. Everything a session produces stays in the browser until exported.

[← Back to README](../README.md)

## Modules

`main.js` owns the page: renderer, camera, tools, panels and the frame loop. The other modules each own one subject.

```mermaid
flowchart TB
    main["main.js<br/>renderer · tools · HUD · frame loop"]

    subgraph data["Data in"]
        geo["geo.js<br/>local frame · tiles · elevation · search"]
        osm["osm.js<br/>Overpass query · OSM parsing"]
        transit["transit.js<br/>timetables · ridership · live buses"]
        datagov["datagov.js<br/>data.gov.my client · weather · income"]
        cache["cache.js<br/>Cache API / IndexedDB"]
    end

    subgraph worldg["3D world"]
        world["world.js<br/>terrain · water · roads · trees · edits"]
        buildings["buildings.js<br/>roofs · facade shader"]
        surroundings["surroundings.js<br/>paving · gardens · car parks · shrubs"]
        vehicles["vehicles.js<br/>car, bus and people models"]
        grass["grass.js"]
        rain["rain.js"]
        mirror["mirror.js"]
        photoreal["photoreal.js<br/>Google 3D Tiles (optional)"]
        labels["labels.js<br/>names"]
    end

    subgraph sim["Models"]
        planner["planner.js<br/>grid · six scores · commutes"]
        agents["agents.js<br/>road graph · A* · commuters"]
        greening["greening.js<br/>canopy · heat · runoff · cost"]
        missions["missions.js"]
        species["species.js<br/>plant palette · covers"]
    end

    subgraph people["Sessions"]
        workshop["workshop.js<br/>Dream / Reality rounds"]
        research["research.js<br/>consent · log · survey"]
        study["study.js"]
        tutorial["tutorial.js"]
        print["print.js<br/>paper board"]
        i18n["i18n.js<br/>EN / BM"]
        ui["ui.js"]
    end

    main --> data & worldg & sim & people
    osm --> cache
    datagov --> cache
    transit --> datagov
    world --> buildings & surroundings & species & mirror
    surroundings --> vehicles
    agents --> vehicles
    grass --> surroundings
    planner --> world
    missions --> planner
    greening --> planner & species
    workshop --> planner & greening
    research --> workshop & study
```

### Code map

| File | Role |
|---|---|
| `js/main.js` | Renderer, sky and lighting, place picker, HUD, tools, dashboard, frame loop |
| `js/geo.js` | Local metre frame, tile mosaics, elevation decode, imagery, search |
| `js/osm.js` | Overpass query, OSM parsing, ring stitching and clipping |
| `js/transit.js` | data.gov.my timetables, ridership and live vehicle positions (with a small GTFS-realtime decoder) |
| `js/datagov.js` | data.gov.my client with the rate limit; weather forecast and warnings, district income, place matching, forecast-to-sky mapping |
| `js/cache.js` | Download cache: Cache API on localhost and https, IndexedDB on plain-http network addresses |
| `js/world.js` | Terrain block, ground painting, water (shore field, foam), buildings, roads, trees (two levels of detail), edit operations, stats |
| `js/buildings.js` | Roof-shape geometry, building-part solids, facade shader (windows, weathering, roof tiles, wet roofs) |
| `js/surroundings.js` | Ground around buildings: paving, gardens, rule-placed trees, shrubs, car parks and parked cars, pitch markings, fences, pools, covered walkways, ground detail shader |
| `js/vehicles.js` | Low-poly car, hatchback, motorcycle, bus and pedestrian models; per-instance paint and night lights |
| `js/grass.js` | Close-up grass tufts around the point looked at |
| `js/rain.js` | Rain streaks around the camera and lightning flashes |
| `js/mirror.js` | Mirror reflections in the water plane nearest the view |
| `js/photoreal.js` | Google Photorealistic 3D Tiles view: loading, frame alignment, clipping, height calibration |
| `js/labels.js` | Building, place and road name labels: ranking, overlap and line-of-sight checks |
| `js/planner.js` | CityScope-style planning grid, bricks, indicators, commute model, ground overlays |
| `js/agents.js` | Road graph, A* routing, commuter agents, traffic loads |
| `js/greening.js` | Canopy, paving, heat, storm runoff, irrigation and cost estimates |
| `js/missions.js` | Mission recipes, witness calibration, win check, stars |
| `js/species.js` | Plant palette, yard ground covers, reason tags |
| `js/workshop.js` | Dream and Reality rounds, "why" questions and rankings, presentation, gallery |
| `js/research.js` | Consent, anonymous session log, survey, data export, facilitator view |
| `js/study.js` | Study details for the consent screen; `demo: true` runs it as a concept demo |
| `js/tutorial.js` | Guided tour |
| `js/print.js` | Paper board for printing |
| `js/i18n.js` | English and Bahasa Melayu text |
| `js/ui.js` | Element builder, modal dialog, downloads, CSV |

## Building a place

Pressing **Build this place** fetches three data sets at once, then builds the world in a fixed order. Each download goes through the cache first, so a place opened before loads in about a second.

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant M as main.js
    participant C as cache.js
    participant T as Terrain tiles (AWS)
    participant O as Overpass API
    participant G as data.gov.my
    participant W as world.js

    U->>M: Build this place
    par elevation
        M->>C: elevation tiles
        C-->>T: on a cache miss
        T-->>M: Terrarium PNGs
    and map features
        M->>C: OSM features
        C-->>O: on a cache miss (30–90 s, mirrors tried in turn)
        O-->>M: buildings, roads, water, land use, trees
    and public transport
        M->>G: timetables covering the area (Malaysia only)
        G-->>M: stops and service levels
    end
    M->>W: new World(frame, elevation, osm)
    W-->>M: terrain, water, buildings, roads, trees, surroundings
    M->>M: enterWorld: planner, commuters, labels, grass, shader warm-up
    par after the world shows
        M->>G: weather and income (rate-limited)
        M->>G: live buses, once a minute
        M-->>M: satellite imagery for the Satellite ground toggle
    end
```

Inside `new World(...)` the order matters, because each step reads what the one before produced:

```mermaid
flowchart LR
    a["Coastline:<br/>sink sea cells"] --> b["Carve water<br/>to its surface"] --> c["Terrain mesh"] --> d["Paint ground<br/>texture + surface classes"] --> e["Water<br/>+ shore field"] --> f["Buildings"] --> g["Roads, rail,<br/>drains (8×8 tiles)"] --> h["Trees<br/>(not in water)"] --> i["Flood check"] --> j["Surroundings:<br/>paving, car parks,<br/>shrubs, fences"]
```

## The frame loop

The loop draws only as often as needed. Input or an edit gives full frame rate for 1.5 s; moving traffic or rain gives about 30 fps; a still scene gives about 15 fps, enough for drifting clouds, ripples and swaying trees. Auto quality only counts full-rate frames.

```mermaid
flowchart TD
    start(["requestAnimationFrame"]) --> busy{"Input, tool, edit,<br/>flight or refresh<br/>in play?"}
    busy -->|yes| draw
    busy -->|no| movers{"Traffic or<br/>rain moving?"}
    movers -->|"yes, 33 ms passed"| draw
    movers -->|"no, 62 ms passed"| draw
    movers -->|"too soon"| skip(["skip this frame"])
    draw["Update: camera · cursor pick · tool ·<br/>roads tick · car detail · tree detail ·<br/>buses · commuters · labels · rain · grass"] --> shadows{"Shadow casters<br/>changed?"}
    shadows -->|"view moved"| near["Redraw sharp shadow map"]
    shadows -->|"scene changed"| both["Redraw both shadow maps"]
    shadows -->|no| water
    near --> water
    both --> water
    water{"High quality and<br/>water in view?"} -->|"camera moved"| mirror["Redraw mirror (40%)"]
    water -->|no| render
    mirror --> render["Render: scene → AO → night bloom → output"]
    render --> after["Deferred work: indicators,<br/>dashboard, commuter trips"]
```

## How an edit stays fast

An edit changes only what it touches, shows the change on the next frame, and refreshes the indicators just after. Times measured at KLCC, 2 km:

```mermaid
sequenceDiagram
    actor U as User
    participant M as main.js
    participant W as world.js
    participant P as planner / greening

    U->>M: stroke, click or drag
    M->>W: edit (sculpt, place, plant, bulldoze, paint)
    W->>W: refit only the brushed terrain patch
    W->>W: mark touched road tiles dirty
    W->>W: log the changed rectangle
    M->>M: next frame shows the edit
    Note over M: stroke ends
    M->>W: finishEdit
    W->>W: rebuild dirty road tiles,<br/>redraw coverage rasters in the rectangle,<br/>drape paving, cars and shrubs onto new ground
    M->>M: undo step saved
    M->>P: after the frame: recompute scores, greening, trips
    P-->>M: dashboard and overlays
```

| Edit | How it is kept quick | Time |
|---|---|---|
| Raise, Lower, Smooth, Flatten (each frame) | Only the brushed patch of terrain is refitted; its normals come from the height grid | 1–2 ms |
| End of a sculpt stroke | Roads are drawn in 8 × 8 tiles; only tiles under the stroke are rebuilt. Paving, fences, parked cars and shrubs are moved onto the new ground, not laid out again | about 60 ms |
| Bulldozing across a road | Only tiles whose roads were split are rebuilt; the coverage rasters (for pavements and the Greening paved share) are redrawn just around the cut | about 50 ms |
| Height exaggeration | Each road vertex keeps its ground and bridge deck height in metres, so roads are rescaled, not rebuilt | about 80 ms |
| Painting grid bricks | The planning model reruns at most every 120 ms while dragging, then once at the end | — |

## Where data is kept

```mermaid
flowchart LR
    subgraph browser["Each browser, per address"]
        cacheapi[("Cache API<br/>or IndexedDB")]
        local[("localStorage")]
    end
    net["Elevation · OSM ·<br/>data.gov.my"] -->|"downloads"| cacheapi
    local --- plans["Saved plans<br/>per place and size"]
    local --- research["Research sessions<br/>until exported"]
    local --- prefs["Language · quality ·<br/>tour seen · missions"]
    research -->|"Export"| files["JSON + CSV files"]
    plans -->|"Export plans"| files
```

The Cache API only exists on `localhost` and https pages, so plain-http network addresses (tablets on a LAN) fall back to IndexedDB. Data is stored per address: if the laptop's IP changes, tablets see an empty app and the old data stays under the old address.

## Deployment

| Option | What it serves | Notes |
|---|---|---|
| `serve.py` | The folder, with caching off | For development and LAN workshops (`--lan`) |
| Docker (`Dockerfile`, `nginx.conf`) | nginx 1.27 on Alpine | gzip for scripts and styles, app files revalidated on each load, three.js r169 inside the image (the import map is rewritten to `/vendor/three/`), pinned files cached for a year |
| GitHub Pages | The `main` branch as is (`.nojekyll` keeps files unprocessed) | Live at https://albinlk.github.io/LandscapeBuilder/, republished on every push; https enables the Cache API on every device. The site is public even though the repository is private |
