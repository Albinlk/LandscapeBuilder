# Rendering

How the 3D world is drawn, and how quality adapts to the device. Rendering never changes the simulation: scores, edits and picking use the same data whatever the quality level.

[← Back to README](../README.md)

## One frame

```mermaid
flowchart LR
    subgraph pre["Before the main render, only when needed"]
        s1["Sharp shadow map<br/>fitted to the view"]
        s2["Coarse shadow map<br/>of the whole block"]
        m["Mirror of the scene<br/>in the nearest water<br/>(High, 40% size)"]
    end
    pre --> r["Scene render<br/>4× multisampled, half-float"]
    r --> ao["Ambient occlusion<br/>(GTAO; full size on High,<br/>half on Medium)"]
    ao --> b["Night bloom<br/>(street lights, windows)"]
    b --> o["Output: ACES tone<br/>mapping, sRGB"]
```

When neither ambient occlusion nor bloom is on, the scene is drawn straight to the screen.

## Shadows in two levels

```mermaid
flowchart TB
    p["A point on screen"] --> q{"Inside the sharp<br/>shadow map?"}
    q -->|"well inside"| near["Sharp map<br/>(4096 px over 80 m to 3 km,<br/>sized by zoom and tilt)"]
    q -->|"near its edge"| blend["Blend of both"]
    q -->|"outside"| far["Coarse map<br/>(2048 px over the whole block)"]
```

The sharp map follows the ground under the point looked at, grows in 15% steps and is snapped to whole texels, so shadow edges do not crawl as the camera moves. The coarse map is redrawn only when the scene or the sun changes, never for camera moves. Both are redrawn on demand, not every frame. This is done with a small patch to three.js's shared lighting code, so every lit material gets it.

## Features

| Feature | How |
|---|---|
| Building parts | OSM `building:part` (Simple 3D Buildings): an outline with parts is drawn as its parts, using `height`, `min_height`, `building:levels`, `building:min_level` |
| Roof shapes | `roof:shape` flat, gabled, hipped, pyramidal, skillion, dome (onion, gambrel, mansard etc. map to the nearest). Gables work on any footprint; hips need a near-rectangular one. Untagged small houses get a hipped or gabled roof. `roof:height`, `roof:levels`, `roof:direction`, `roof:colour`, `building:colour` are honoured |
| Windows | Procedural shader windows by building type (apartments, glass office, industrial, house); they fade to an average tone far away and light up at night |
| Weathering | Walls get plaster tone, rain streaks and grime at the foot; roofs get stains, and pitched roofs tile courses. Fine detail fades with distance |
| Ambient occlusion | three.js GTAO pass; toggle **Ambient occl.** in the World panel |
| Sky | A gradient dome with the sun, drifting cumulus clouds, and an environment map built from it, so glass and water reflect the current sky |
| Sky and weather | With **Forecast sky** on, today's MET Malaysia forecast for the slider time sets cloud cover, greyness, haze and a smoke tint for jerebu; rain and thunderstorms add rain streaks, darker wet roads and roofs, and lightning flashes. See [Data sources](data-sources.md#weather-and-the-sky) |
| Water | Two ripple layers drifting different ways; mapped water turns greener in the shallows and gets foam along its banks, from a distance-to-shore field. On High quality the water plane nearest the view mirrors the scene, redrawn when the camera moves |
| Shadows | Two levels, as above |
| Cloud shadows | The cloud layer, taken as 1.5 km up, shades the sun's light on the ground, roofs and trees, drifting with the clouds and following the forecast cover. Done in the shared lighting chunk, so every lit material gets it; off on Low quality |
| Trees | Within 350 m of the camera in full detail, beyond that in a simple form (537k → about 200k triangles on a 2 km test site). The two forms dissolve into each other over the last 60 m (a screen-door fade that follows the camera every frame), so trees don't pop as you move. Seven low-poly shapes (broadleaf, conifer, palm, rain tree, fruit tree, flowering tree, shrub); crowns sway in the wind. Map trees follow the local mix by latitude and setting; planted ones take the chosen species' shape. Trees are never placed in mapped water |
| Close-up grass | Grass tufts on green natural ground within 45 m of the point looked at, swaying with the trees; half density on Medium, off on Low |
| Ground detail | Close up, the terrain shader adds what the ground texture (about 1 m per pixel) cannot hold: mottled grass, paving slabs with joints, asphalt grain and stains. The kind of surface is stored in the ground texture's alpha channel |
| Streets | Town roads get kerbed pavements where the area is built up (or as tagged with `sidewalk=*`). Dashed centre lines (solid on four lanes and more), lane and edge lines, zebra crossings where mapped. Monsoon drains are concrete channels |
| Streetlights | Poles every 25–55 m along lit road classes; at night the heads glow, roads get warm light pools, and bloom adds halos |
| Surroundings | Dressed by rule, since OpenStreetMap rarely maps them: paved forecourts round shops and offices; gardens, porches and driveways round houses; shrubs along walls; car parks with 2.5 × 5 m bays about two-thirds full of parked cars |
| Shophouse fronts | Shops and commercial buildings in built-up streets get a covered five-foot way (*kaki lima*) on posts and a row of signboards, one per shop unit of about 5.5 m, on walls that face a street within about 14 m. They are part of the building, so bulldozing and terrain edits move them with it |
| Trees by rule | Street trees about every 12 m along town roads, a tree in about half of house gardens, trees round large buildings and car park edges. They count towards canopy and can be bulldozed |
| From the map where present | Fences, walls, hedges and retaining walls; outdoor pools; roofs over covered walkways; pitch markings and coloured courts by `sport=*` |
| Traffic | Commuters drive real-size cars, motorcycles and buses, and walk; head and tail lights glow at night. Live buses use the same model in their route colour. On 4 km maps everything is drawn at double size |
| Traffic rules | Cars only on car roads, one-way streets obeyed, driving on the correct side for the country, buses and motorcycles in the kerb lane, slowing behind the vehicle ahead; pedestrians on footways and pavements |
| Names | Building, place and road names from OpenStreetMap, ranked by importance and distance and never overlapping, hidden when behind a building; road names follow the road. Follows the language toggle where `name:en` / `name:ms` exist |
| Coastlines and sea | OSM `natural=coastline` splits the area into sea and land regions; sea cells sink below 0 m and deepen offshore |
| Ground under tall buildings | Elevation tiles include building bulk; terrain under footprints taller than 10 m is re-estimated from the surrounding ground |

## Quality levels

A badge in the bottom-left corner shows frames per second and the current level. Pick a level in the World panel's **Quality** row.

| Level | Ambient occlusion | Night bloom | Sharp shadow map | Max pixel ratio | Grass | Water mirror |
|---|---|---|---|---|---|---|
| High | full size | on | 4096 | 2 | full | on |
| Medium | half size | on | 2048 | 1.5 | half | off |
| Low | off | off | 1024 | 1 | off | off |

```mermaid
stateDiagram-v2
    direction LR
    [*] --> High
    High --> HighTrim: under 42 fps
    HighTrim --> HighTrim: still under 42 fps,<br/>resolution −10% (to 70%)
    HighTrim --> Medium: under 28 fps for 2 s<br/>at 70%
    HighTrim --> High: over 55 fps,<br/>resolution +5% back to 100%
    Medium --> Low: same rule
    Low --> Medium: over 55 fps for 8 s
    Medium --> High: over 55 fps for 8 s
```

**Auto** (the default) first trims the drawing resolution in 10% steps down to 70%, and only drops a level when that is not enough. It climbs back after eight fast seconds; if a climb is followed by a drop within 15 s, it stays down for a minute. Frames drawn at the idle rate are not counted. Shaders are compiled while a place loads, so the first use of a tool, the first look at water or the first night does not stall.

## Google Photorealistic 3D Tiles (optional)

The World panel's **Photoreal view** streams Google's photogrammetry mesh for the current area with [3DTilesRendererJS](https://github.com/NASA-AMMOS/3DTilesRendererJS) (`3d-tiles-renderer@0.4.5`, loaded from jsDelivr only when switched on).

| Step | Detail |
|---|---|
| Get a key | Google Cloud console: create an API key, enable **Map Tiles API**, attach a billing account. Usage is billed to that account |
| Use it | Paste the key, tick **Show Google 3D**. Tick **Remember key** to keep it in this browser's localStorage (off by default) |
| What happens | The game's own terrain, buildings, roads and trees hide; the photo mesh is clipped to the same square and rotated into the game's frame. Its height is matched to the game terrain by sampling ground points once tiles load. Height exaggeration is locked to ×1 and editing tools pause |
| Errors | If nothing loads within 8 s the game asks Google why and shows the reason (bad key, API not enabled, billing) |

Google's terms apply: keep the attribution shown in the footer, and do not cache or export the tiles.
