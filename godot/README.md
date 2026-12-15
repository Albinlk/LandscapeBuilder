# RealTerra Desktop (Godot 4)

A native desktop tool for redesigning real places: it imports a DEM and OpenStreetMap roads and buildings onto a local metric grid, then lets you draw graded roads with cut and fill and retaining walls, sculpt and bulldoze terrain non-destructively, and save the result. It sits alongside the [web app](../README.md), which stays the tool for tablet workshops; this one is for detailed design work on a laptop or desktop.

[← Back to the main README](../README.md)

```mermaid
flowchart LR
    dem["16-bit PNG DEM<br/>(or Float32 EXR)"] --> gis["GisImporter<br/>decode · scale to metres"]
    vec["GeoJSON / OSM JSON"] --> gis
    gis --> base["Session base heights<br/>(DEM + OSM road beds)"]
    base --> mod["TerrainModifier<br/>base + sparse deltas"]
    mod --> t3d["Terrain3D<br/>(only edited regions update)"]
    mod --> col["64 m collision chunks<br/>(only touched chunks rebuild)"]
    tools["ToolManager<br/>Road · Bulldoze · Level"] -->|edits| mod
    tools -->|roads| net["RoadNetworkManager<br/>grading · junctions · walls"]
    net -->|cut and fill| mod
    mod -->|deltas| save["SaveLoadManager<br/>.res: splines · buildings · deltas"]
    net --> save
```

## Run it

| Step | Command or action |
|---|---|
| 1. Get Godot | [Godot 4.3 standard](https://godotengine.org/download/archive/4.3-stable/) or newer (not the .NET build) |
| 2. Get Terrain3D (MIT, ~50 MB, not in git) | `py tools/fetch_terrain3d.py`, run from this `godot/` folder |
| 3. Open | Godot project manager → Import → `godot/project.godot`; the first import takes a minute |
| 4. Play | F5. The included sample, Perdana Botanical Garden in Kuala Lumpur (2 km, 1 m DEM), loads in about 15 s the first time, about 4 s after |

On a laptop with an integrated GPU, tick **Laptop Quality** on the `Main` node, or run with `-- --laptop`.

## Controls

| Input | Action |
|---|---|
| W A S D, screen edges, middle-drag | Pan |
| Right-drag | Orbit |
| Wheel | Zoom (exponential, eased; the camera never goes below the ground) |
| **0** Inspect | Navigate; the status line shows the ground height under the cursor |
| **1** Road | Left-click places control points on the ground with a live preview, coloured green / amber (> 8 %) / red (> 12 %) by grade, with the expected length of retaining wall. **Enter** or double-click builds it, right-click cancels |
| **2** Bulldoze | Drag: ground returns to the pristine base; roads and buildings in the brush are removed |
| **3** Level | Drag to sculpt. **R** raise, **L** lower, **F** flatten (to the height where the stroke began). **[ ]** radius, **- =** opacity |
| Save / Load | `user://realterra_save.res` |

## What each system does

```mermaid
flowchart TD
    click["Clicks on the terrain<br/>(raycast on collision layer 1)"] --> curve["Curve3D through the points<br/>(Catmull-Rom handles)"]
    curve --> sample["Sample every 1.75 m"]
    sample --> deck["Deck height: centre-line ground,<br/>smoothed ±10 m, pinned to junction heights"]
    deck --> walls{"Cut slope to natural ground<br/>over 6 m steeper than 45°?"}
    walls -->|yes| wall["Retaining wall at the shoulder;<br/>ground behind stays natural"]
    walls -->|no| blend["Smoothstep blend from deck<br/>back to natural ground over 6 m"]
    wall & blend --> write["Write cells: ground under the half-width<br/>plus shoulder at deck height"]
    write --> commit["commit(): Terrain3D regions + collision<br/>chunks inside the dirty rectangle only"]
    commit --> mesh["Ribbon: cambered deck +0.05 m along the normal,<br/>raised curbs, UV across clamped, along tiled"]
```

| System | Files | How it meets the brief |
|---|---|---|
| GIS ingestion | `scripts/core/GeoUtils.gd`, `GisImporter.gd`, `MapConfig.gd`, `MapFeature.gd` | `X = Δlon·π/180·R·cos(lat0)`, `Z = −Δlat·π/180·R`; `Y = Min + v/65535·(Max − Min)`. Godot's own PNG loader cuts 16-bit to 8-bit, so the PNG is decoded in GDScript (zlib + scanline filters) and cached as a Float32 EXR in `user://dem_cache`. EXR input is read directly. GeoJSON and Overpass JSON both work |
| Roads and earthworks | `scripts/road/RoadSegment.gd`, `RoadNetworkManager.gd`, `RoadMeshGenerator.gd`, `RoadData.gd` | As in the diagram. Ends snap to nodes within 6 m, or split a road they land on. Three or more ends make a junction: a levelled pad, with ribbons trimmed back and decks pinned to one height. Meshes merge per 256 m chunk (3 draw calls a chunk) |
| Terrain edits | `scripts/terrain/TerrainModifier.gd`, `TerrainEditBuffer.gd`, `TerrainBrush.gd` | Base heights stay in memory; edits live in a sparse `Vector2i → float` delta buffer. A write marks a dirty rectangle, and `commit()` sends only that rectangle to Terrain3D (`update_maps` on edited regions) and rebuilds only the 64 m `HeightMapShape3D` chunks it overlaps. The DEM file is never written |
| Texturing | `shaders/terrain_pbr.gdshader`, `shaders/road_asphalt.gdshader` | Terrain3D's vertex stage plus a new fragment: grass below 25°, scree 25–45°, bedrock above 45° (blended), triplanar projection above 20°, and curvature wetness (hollows darker and glossier). Roads: asphalt, dashed centre line on roads wider than 5.5 m, edge lines |
| Camera and tools | `scripts/camera/RTSCamera3D.gd`, `scripts/core/ToolManager.gd`, `scripts/ui/HUD.gd` | As in Controls |
| Saving | `scripts/core/SaveLoadManager.gd`, `SaveGame.gd` | One `.res` holding road control points, building instances and the delta buffer. Loading re-applies deltas, then re-samples roads (their grading is already in the deltas) |
| Buildings | `scripts/buildings/BuildingManager.gd`, `BuildingData.gd` | Footprints extruded on the lowest ground under them (0.5 m foundation), flat roofs, merged per 256 m chunk; re-seated when the ground under them changes |

### Data flow when a place loads

```mermaid
sequenceDiagram
    participant M as Main.gd
    participant G as GisImporter
    participant T as TerrainModifier
    participant R as RoadNetworkManager
    participant B as BuildingManager
    M->>G: load_dem (PNG decode, or EXR cache)
    M->>G: load_features (GeoJSON)
    alt graded base cached
        M->>T: setup(cached base)
        M->>R: import_osm(grade = false): sample, walls, mesh
    else first launch
        M->>T: setup(DEM), baking on
        M->>R: import_osm: grade every OSM road into the base
        M->>M: save base as EXR cache
    end
    M->>T: publish: Terrain3D import + all collision chunks
    M->>B: import_osm: extrude buildings
```

## Your own area

The tool expects a DEM already on the local grid, with the datum at the image centre.

| Step | In QGIS (or with the sample script) |
|---|---|
| 1 | Reproject the DEM to the local UTM zone (Malaysia: EPSG:32647 or 32648) at 1 m pixels, clipped to a square centred on your datum |
| 2 | Raster → Conversion → Translate: output type UInt16, scale from the DEM's min–max to 0–65535, PNG. Note the min and max |
| 3 | Export roads and buildings as GeoJSON in WGS84 (EPSG:4326) |
| 4 | Make a `MapConfig` resource (`.tres`) with the file paths, datum lat/lon, min/max elevation and pixel spacing, and set it on the `Main` node |

`tools/make_sample.py` does all four from open data, for any point:

```bash
py tools/make_sample.py --lat 3.1435 --lon 101.6850 --size 2048 --spacing 1 --out assets/heightmaps/perdana
```

Elevation is from Mapzen Terrain Tiles; map data © OpenStreetMap contributors (ODbL), which the included sample uses too.

## Checks and measured speed

```bash
godot --headless --path . -s tools/run_tests.gd
```

48 checks: the coordinate and height formulas, 16-bit PNG decode against Pillow, edits staying sparse with the base untouched, single-chunk collision rebuild and raycast, grading (walls on the cut side only, deck, shoulder, smoothstep fill, untouched ground beyond), junction splitting, building winding, save and load round trip, and the real tools driven in the main scene. All pass on Godot 4.3.

`tools/bench.gd` opens a window and measures three views. Measured on an earlier 2 km test site (2049² heightmap, 1,499 road segments, 900 buildings); the included Perdana sample is denser (2,354 roads, 888 buildings):

| View | GPU time, RTX 2070 Super | Same, laptop quality | Draw calls |
|---|---|---|---|
| Overview (1.8 km) | 4.2 ms | 2.5 ms | 508 |
| District (450 m) | 4.4 ms | 2.4 ms | 468 |
| Street (90 m) | 3.3 ms | 1.8 ms | 355 |

| Edit | Time |
|---|---|
| One brush frame, 15 m radius | 3–5 ms |
| A 430 m road: grade, walls, mesh | 80–110 ms (once, on Enter) |
| Load, first launch / cached | about 15 s / about 4 s |

The target was 60 fps on a mid laptop (Iris Xe or GTX 1650 class). It is **not yet measured on such a laptop**. An Iris Xe is roughly 4–6 times slower than the card above, which puts laptop quality at about 9–13 ms a frame.

## Known limits

| Limit | Upgrade path |
|---|---|
| Godot 4.3 has no typed dictionaries, so the delta buffer is a plain `Dictionary` behind a typed `Resource` | Switch to `Dictionary[Vector2i, float]` when the minimum moves to Godot 4.4 |
| Junctions join road ends only; roads that cross without an end there do not meet | Detect crossings and split both roads |
| No texture files are shipped: bands use tints with procedural grain. The shader takes CC0 albedo and roughness maps (e.g. from ambientCG) in its uniforms | Add normal maps with triplanar normal blending |
| Retaining walls are plain concrete boxes; no bridges or street lights yet | Use modular models from `assets/models/` |
| No building placement tool; buildings come from OSM | Add a Mode 4 that extrudes a drawn footprint |
| The first launch grades all OSM roads in GDScript (about 15 s for a 2 km sample) | Move grading to a worker thread, or C# / GDExtension |
| Exported builds need `*.geojson` added to the export resource filter | Add it in the export preset |

## Licences

Everything it depends on is free and open source: Godot 4.3 (MIT) and Terrain3D v1.0.0 (MIT); the terrain shader's vertex stage is Terrain3D's own. No paid assets or proprietary APIs are used. The RealTerra repository itself has no licence file yet (future work E5); pick MIT, Apache 2.0 or Zlib to match.
