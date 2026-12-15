# RealTerra Sandbox

[![CI](https://github.com/Albinlk/LandscapeBuilder/actions/workflows/ci.yml/badge.svg)](https://github.com/Albinlk/LandscapeBuilder/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A browser sandbox that rebuilds any real place in 3D from open map data, then lets people reshape it: sculpt the ground, add buildings, plant trees, design yards and paint land-use plans, while indicators for density, access, greening, heat and runoff update as they go. It is tuned for Malaysia (local weather, income, public transport, Bahasa Melayu) and for group workshops on tablets.

> **Concept demo.** RealTerra is a research concept, not an approved study or a planning tool. Its population, traffic, heat and runoff figures are rough estimates for discussion. See [Models and indicators](docs/models.md) for how each is worked out.

```mermaid
flowchart LR
    A["Pick a place<br/>(map or search)"] --> B["Download open data<br/>elevation · OpenStreetMap ·<br/>timetables · weather"]
    B --> C["Build the 3D world<br/>terrain · buildings · roads ·<br/>trees · water"]
    C --> D{"Edit"}
    D -->|"Raise, Lower,<br/>Smooth, Flatten"| E["Terrain"]
    D -->|"Build, Bulldoze"| F["Buildings and roads"]
    D -->|"Plant, Yard"| G["Plants and ground covers"]
    D -->|"Plan (grid)"| H["Land-use bricks"]
    E & F & G & H --> I["Indicators update<br/>density · proximity · greening ·<br/>heat · runoff · flooding"]
    I --> J["Save, compare,<br/>present, export"]
    I -.->|"try again"| D
```

## Quick start

No build step: the app is plain HTML and ES modules, using three.js r169 from a CDN.

**Try it online, nothing to install:** https://albinlk.github.io/LandscapeBuilder/ (GitHub Pages, republished on every push to `main`).

| Way to run | Command | Open |
|---|---|---|
| **Local, for development** | `python serve.py 5173` | http://localhost:5173 |
| **Tablets on the same Wi-Fi** | `python serve.py 5173 --lan` | The address it prints, e.g. `http://192.168.1.23:5173` |
| **Docker** (nginx, gzip, local three.js) | see below | http://localhost:8080 |

```bash
python serve.py 5173
```

`serve.py` disables browser caching, so edited modules always reload. `python -m http.server 5173` also works, but the browser may keep old copies. ES modules do not load from `file://`.

Docker builds an nginx image that serves the app compressed and ships three.js inside the image:

```bash
docker build -t realterra .
```

```bash
docker run -d --name realterra -p 8080:80 --restart unless-stopped realterra
```

The container holds a copy of the code, so rebuild and restart it after editing. Pick a place, press **Build this place**, and the first download takes 30–90 s; after that the place loads from the browser's cache in about a second.

## What you can do

| Tool | Key | In short |
|---|---|---|
| Look | 1 | Orbit, pan and zoom |
| Raise · Lower · Smooth · Flatten | 2–5 | Sculpt the terrain with a brush |
| Build | 6 | Place, line up, move, copy and turn buildings; they snap to roads and refuse clashes |
| Plant | 7 | Brush, line or road-verge planting from a local species palette, with grown-crown previews |
| Bulldoze | 8 | Remove buildings, roads and trees |
| Plan (grid) | 9 | Paint CityScope-style land-use bricks on a 40 × 40 grid and watch six scores change |
| Yard | 0 | Design a house lot: plants, lawn, beds, rain garden, paving; ready-made layouts; copy to neighbours |

Around the tools: a time-of-day slider with a sky that follows **today's MET Malaysia forecast**, a water-level slider for flooding, height exaggeration, live buses, commuter traffic, missions with goals, saved and compared plans, a **Workshop** mode (Dream and Reality rounds) and a **research session** mode with consent, logging and a usability survey. Everything works in **English and Bahasa Melayu**.

The full controls, touch gestures and every tool option are in the [User guide](docs/user-guide.md).

## Documentation

| Document | Read it for |
|---|---|
| [User guide](docs/user-guide.md) | Controls, every tool, planning mode, missions, plants and yards, saved plans |
| [Workshops and research](docs/workshop-and-research.md) | Running a group session on tablets, the Dream and Reality rounds, consent, logging and export |
| [Models and indicators](docs/models.md) | How each score, the greening numbers, transit service, commutes and flooding are estimated |
| [Data sources](docs/data-sources.md) | Where every layer comes from, caching, and the data.gov.my rate limit |
| [Architecture](docs/architecture.md) | Code map, module diagram, how a place is built, the frame loop, and how edits stay fast |
| [Rendering](docs/rendering.md) | How the 3D world is drawn: buildings, roads, water, sky, shadows, quality levels |
| [Future work](docs/future-work.md) | Recommended next steps for research, models, data, features and engineering |
| [RealTerra Desktop (Godot 4)](godot/README.md) | The native desktop design tool: graded roads with cut and fill and retaining walls, non-destructive terrain editing, saves |

## At a glance

| Item | Value |
|---|---|
| Language | JavaScript (ES modules), HTML, CSS; no build step |
| 3D engine | three.js r169 |
| Map picker | Leaflet 1.9.4 with OpenStreetMap tiles |
| Size | 27 modules, about 13,400 lines |
| Area | Squares of 0.5, 1, 2 or 4 km anywhere in the world; Malaysian places get local data |
| Storage | All in the browser: map downloads in the Cache API (or IndexedDB), plans and research data in localStorage |
| Server | Any static file server; `serve.py`, or the Docker image |

## Configuration

There are no environment variables and no keys to set up: every data source used by default is open and keyless.

| Setting | Where | What it does |
|---|---|---|
| Google Maps Platform API key (optional) | Typed into the **Photoreal view** panel in the app | Turns on Google Photorealistic 3D Tiles. Kept only in that browser, and only if you tick remember. Never commit a key |
| Research study details | `js/study.js` | `demo: true` (the default) runs research sessions as a concept demo. See [Workshops and research](docs/workshop-and-research.md) before changing it |
| Port and LAN access | `python serve.py [port] [--lan]` | Default port 5173; `--lan` lets other devices on the network connect |

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for running it locally, the branch and pull request flow, and code style, and follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Please report vulnerabilities privately through the repository's **Security** tab → **Report a vulnerability**, not in public issues. See [SECURITY.md](SECURITY.md).

## Credits and attribution

Map data © OpenStreetMap contributors, available under the [Open Database License](https://www.openstreetmap.org/copyright) (ODbL). Elevation: Mapzen Terrain Tiles on AWS Open Data (SRTM and GMTED2010 courtesy of the U.S. Geological Survey; ETOPO1 from NOAA). Imagery: Esri, Maxar, Earthstar Geographics. Photoreal view: Google. Malaysian data: MET Malaysia, DOSM, Prasarana, KTMB and myBAS through [data.gov.my](https://data.gov.my) (CC BY 4.0). Planning mode after MIT Media Lab's CityScope; Workshop rounds after the Dream Garden Game (Kokroko et al., 2026).

The Godot sample place in `godot/assets/heightmaps/` includes OpenStreetMap data (`perdana.geojson`, ODbL) and elevation derived from Mapzen Terrain Tiles. Third-party libraries, code and data, with their licences, are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

The RealTerra code is released under the [MIT License](LICENSE). Copyright (c) 2026 ALK. Third-party libraries and data keep their own licences (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)); in particular, OpenStreetMap data stays under the ODbL.
