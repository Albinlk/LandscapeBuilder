# Data sources

Every layer comes from open data, downloaded when a place is built and cached in the browser. Malaysian places get extra layers from [data.gov.my](https://data.gov.my).

[← Back to README](../README.md)

```mermaid
flowchart LR
    subgraph world["Anywhere in the world"]
        el["Elevation<br/>Mapzen Terrain Tiles"]
        osm["Map features<br/>OpenStreetMap / Overpass"]
        img["Satellite ground<br/>Esri World Imagery"]
        nom["Search and place names<br/>Nominatim"]
    end
    subgraph my["Malaysia only, via data.gov.my"]
        gtfs["Timetables · ridership ·<br/>live buses"]
        met["MET forecast · warnings"]
        dosm["DOSM household income"]
    end
    el & osm --> build["3D world"]
    img --> build
    gtfs --> scores["Scores and dashboard"]
    met --> sky["Sky, rain and<br/>Local conditions"]
    dosm --> scores
    nom --> met & dosm
    osm --> scores
```

| Layer | Source | Notes |
|---|---|---|
| Elevation | Mapzen Terrain Tiles on AWS Open Data (Terrarium PNG) | No key. Decoded at native resolution. Bogus pits are filled on load |
| Buildings, roads, rail, water, land use, trees | OpenStreetMap via the Overpass API | Slow under load (30–90 s); several public mirrors are tried in turn. Results are cached in the browser |
| Satellite ground | Esri World Imagery | Optional ground texture toggle |
| Public transport (Malaysia) | data.gov.my: GTFS timetables from Prasarana (Rapid KL rail and bus, MRT feeder, Rapid Penang), KTMB and myBAS (10 cities); GTFS-realtime bus positions; daily ridership per line (Data Catalogue API, `ridership_headline`) | No key. Timetables are summarised once and cached for a week. Elsewhere the OpenStreetMap stops are used |
| Weather (Malaysia) | data.gov.my Weather API (MET Malaysia): 7-day forecast for 440 towns, districts and states; weather warnings in force | Cached for 3 hours (forecast) and 20 minutes (warnings); refreshed every 30 minutes while a place is open |
| Household income (Malaysia) | data.gov.my OpenDOSM API, `hh_income_district` | Latest survey year per district, cached for 30 days |
| Place names | Nominatim reverse lookup, in Malay | Matches the area to a MET forecast location and a DOSM district |
| Place search | Nominatim | One request per search |

## Caching

```mermaid
flowchart TD
    req["Download needed"] --> hit{"In the browser<br/>cache and fresh?"}
    hit -->|yes| use["Use the cached copy<br/>(about a second)"]
    hit -->|no| fetch["Fetch from the source"]
    fetch --> store{"Page address"}
    store -->|"localhost or https"| ca[("Cache API")]
    store -->|"plain http on a LAN"| idb[("IndexedDB")]
    ca & idb --> use
```

Browsers only offer the Cache API on `localhost` and https pages, so tablets reaching a laptop by its LAN address use IndexedDB instead. Opening each workshop place on every tablet the day before means the session itself loads from cache.

## The data.gov.my rate limit

All data.gov.my calls go through one client, `js/datagov.js`, that keeps to the API's limit of **4 requests a minute per API** (Weather, Data Catalogue, OpenDOSM, GTFS Static, GTFS Realtime).

```mermaid
sequenceDiagram
    participant A as App
    participant Q as datagov.js queue
    participant G as data.gov.my
    A->>Q: request (e.g. forecast)
    alt fewer than 4 calls to this API in the last minute
        Q->>G: send now
    else limit reached
        Q->>Q: wait for the oldest call to age out
        Q->>G: send
    end
    G-->>Q: 429 Too Many Requests?
    Q->>Q: pause, retry once
    Q-->>A: data, or "unavailable"
```

Several tablets on one network share that limit, so in workshops keep live buses on only on the facilitator's screen. Live buses poll once a minute and back off to every 5 minutes while the API reports it is busy.

## Weather and the sky

With **Forecast sky** on (World panel), the forecast for the time on the slider sets the sky: the morning forecast for 06:00–12:00, the afternoon one for 12:00–19:00, and the night one otherwise. MET's Malay phrases map to the sky like this; *isolated* (di satu dua tempat), *scattered* (di beberapa tempat) and *widespread* (di kebanyakan tempat, menyeluruh) set how strong the effect is.

| Forecast | Cloud cover | Cloud grey | Haze | Rain | Lightning |
|---|---|---|---|---|---|
| Tiada hujan (no rain) | 35% | none | normal | none | no |
| Mendung (cloudy) | 85% | light | ×1.2 | none | no |
| Hujan (rain) | 67–95% | 0.4–0.7 | ×1.5 | 51–100% | no |
| Ribut petir (thunderstorms) | 71–95% | 0.57–0.85 | ×1.6 | 58–100% | yes |
| Berjerebu (haze) | 20% | slight | ×3, yellow-grey | none | no |

Without a forecast (offline, or outside Malaysia), the sky stays fair.
