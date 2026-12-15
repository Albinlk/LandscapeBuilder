# User guide

Everything a player or facilitator needs to drive RealTerra: picking a place, the tools, plans and missions.

[← Back to README](../README.md)

## Getting to a place

```mermaid
flowchart LR
    a["Open the app"] --> b{"Choose the area"}
    b -->|"click the map"| c["Square centred there"]
    b -->|"search a name"| c
    b -->|"preset button<br/>(e.g. KLCC, Kuala Lumpur)"| c
    c --> d["Pick a size:<br/>0.5 · 1 · 2 · 4 km"]
    d --> e["Build this place"]
    e --> f{"Opened before<br/>in this browser?"}
    f -->|yes| g["Loads in about a second"]
    f -->|no| h["Downloads for 30–90 s"]
    g & h --> i["3D world, Look tool,<br/>guided tour the first time"]
```

## Tools

```mermaid
flowchart TB
    tools(("Tools")) --> look["1 Look<br/>orbit · pan · zoom"]
    tools --> sculpt["2–5 Sculpt<br/>Raise · Lower ·<br/>Smooth · Flatten"]
    tools --> build["6 Build<br/>Place · Row · Select"]
    tools --> plant["7 Plant<br/>Brush · Line ·<br/>Along road · Erase"]
    tools --> doze["8 Bulldoze"]
    tools --> plan["9 Plan (grid)<br/>Paint · Rectangle ·<br/>Pick up"]
    tools --> yard["0 Yard<br/>Paint · Rectangle · Fill ·<br/>Layouts · Copy"]
```

| Key | Tool | Action |
|---|---|---|
| 1 | Look | Left-drag rotate, right-drag pan, wheel zoom |
| 2–5 | Raise / Lower / Smooth / Flatten | Hold left mouse on terrain |
| 6 | Build | **Place**: click to place; it turns to face the nearest road and sits back 3 m from it (**Snap to roads**; hold Shift to place freely). **Row**: drag to lay a row along the road (houses touch, like terraces; other types keep 4 m apart). **Select**: click a building you added, drag to move it, `R` / `Shift+R` (or Alt+wheel) turn it, `Ctrl+C` / `Ctrl+V` or **Duplicate** places copies, `Del` removes it, `Esc` lets go. The preview turns red, and the click is refused, over buildings, car roads, rail or water |
| 7 | Plant | Pick a plant (or Local mix). **Brush**: hold left mouse; new trees keep their grown crowns apart. **Line**: drag a line. **Along road**: click a road to plant both verges. Line and road modes use the **Spacing** slider (4–25 m) and preview each spot as the plant's grown crown. **Erase** (or Alt with the brush) removes plants. Faint discs show the grown crowns of plants near the pointer. Trees never land on roads, buildings or water |
| 8 | Bulldoze | Removes buildings, roads and trees in the brush |
| 9 | Plan (grid) | Paint land-use bricks on a 40 × 40 grid. **Rectangle** mode or Shift-drag fills a block of cells as one undo step. **Pick up** mode or Alt+click copies a cell's brick and floors. `+` / `−` or Alt+wheel over a brick changes its floors. Pointing at a cell shows see-through blocks and a card with the change in people, jobs and each score before you click |
| 0 | Yard | Click a house to open its yard, fitted round it out to its road and neighbours (up to 14 m a side; elsewhere a 40 m square), on a north-up 2 m grid. Place single plants and paint ground covers: **Paint** cell by cell, **Rectangle** by dragging, or **Fill** a connected patch of the same ground. **Layouts** lay out a front yard (driveway, lawn, flower border), a rain garden (rain garden in the lowest fifth, mulch round the house) or an edible garden (vegetable beds between mulch paths, fruit trees), facing the road. **Copy** repeats the yard round up to 16 similar houses within 90 m, each turned to face its own road |
| `[` `]` | Brush size | Smaller / larger |
| Ctrl+Z | Undo | Undo the last stroke (also the ↶ button) |
| Ctrl+Y or Ctrl+Shift+Z | Redo | Redo (also the ↷ button) |

With any tool other than Look: right-drag rotates the view, Shift + right-drag pans.

Undo covers sculpting, building, planting, yard edits, bulldozing (including cut roads) and brick painting. One stroke, or one Build click, is one step; the last 30 steps are kept. History is cleared when a saved plan is loaded, a mission starts, or a new place is built, since those rebuild the whole grid.

### Phones and tablets

| Device | How it works |
|---|---|
| **Phones** (screens up to 760 px wide) | Tools sit in a scrollable bar along the bottom with their options just above it; the World / Dashboard / Missions panel opens as a sheet from the ☰ button; the mission tracker sits at the top and folds to its title when tapped. Starting a mission closes the sheet |
| **Touch** | In Look, one finger rotates and two fingers pan and pinch-zoom. With any other tool, one finger uses the tool and two fingers rotate and pinch-zoom. A one-finger stroke starts after 140 ms or 10 px of movement, so a second finger in that window turns it into a view gesture without editing. Taps place buildings and paint single bricks; Build has a **Rotate 15°** button in place of the R key |

The **◧** button shows **before and after**: the real city and your plan from the same viewpoint, with a divider to drag between them (arrow keys move it too; Esc closes). It needs at least one edit, and leaves your plan, scores and undo history as they were. The **📷** button saves the current view as a PNG, 3840 px wide, without cursors or names, for posters and reports (larger screens only). Neither works while the Google 3D view is on.

The **?** button replays the guided tour (shown once per browser): one icon and one short sentence per step, with a spotlight on the control and an optional read-aloud button. **BM / EN** switches the whole interface between Bahasa Melayu and English (remembered in this browser).

## The World panel

| Control | What it changes |
|---|---|
| Height exaggeration | Stretches the terrain up to show relief; roads and buildings follow |
| Water level | Raises a flat water surface; flooded buildings are counted on the Dashboard |
| Time of day | Sun, shadows, sky, street lights and lit windows; the forecast icon for that time shows beside it |
| New planting age | Shows the trees and shrubs you planted at planting, after 5 or 10 years, or grown (20 years). The picture only: the greening figures count grown trees. Growth rates are illustrative |
| Ground | Map colours or satellite imagery |
| Quality | Auto, High, Medium or Low; see [Rendering](rendering.md#quality-levels) |
| Layers | Shadows, ambient occlusion, buildings, roads and rivers, trees (and close-up grass), names, forecast sky |
| Local conditions (Malaysia) | MET 7-day forecast, weather warnings in force, district household income |
| Photoreal view | Google 3D Tiles with your own key; see [Rendering](rendering.md#google-photorealistic-3d-tiles-optional) |

## Reading the Dashboard

| Part | What it tells you |
|---|---|
| **ⓘ** beside a figure | What it measures, the data behind it, and how far to trust it. It stays open while you edit |
| Small grey line under a figure | The range the figure could fall in if its rough coefficients are off (heat, runoff), or a second figure (yearly upkeep, carbon taken up a year, habitat patches) |
| Who is left out | The fifth of residents worst off for walking access, shade and heat, next to the average resident. Red marks a large gap |
| Test the guesses (±20%) | Scores the plan again with each main guess 20% lower and higher, and lists the scores that move. Run it again after you edit |

See [Models and indicators](models.md) for the formulas.

## The neighbourhood game

The **Missions** tab starts with a game for one place. **Start the game** resets the map to the real city; progress, stars and badges are kept in this browser, per place and area size.

| Part | How it works |
|---|---|
| Residents' requests | Up to six residents, picked from the real data: the hottest homes with little canopy, and the most people with no park, shops or frequent stop within a 500 m walk. Each has a marker over their home; the round button flies there. A shade request is met by six points more canopy over the 150 m round the home; the others when the walk drops to 500 m |
| Budget | Everything is paid from a council budget. Planting, ground covers and park bricks use the greening costs; other bricks, placed buildings (RM 1,500 per m² of floor) and demolition (RM 50,000 a building) use placeholder rates. Over budget, a level cannot be won |
| Happiness | 40, plus up to 60 for how far the requests are met, less 30 when over budget |
| Feedback | After each edit, the change in canopy, money and happiness pops up at the pointer, with a short sound (the 🔊 button mutes it) |
| Storm test | Rain falls and the water rises from the lowest homes by up to 1.5 m, scaled by the plan's runoff against the real city's. It passes when no more buildings flood than in the real city. An illustration, built on the same bathtub flood as the water slider |
| Heatwave test | Shows the heat overlay at 15:00, and where the hottest fifth of residents stand against the real city |
| 20 years | New plantings grow from saplings over eight seconds, with the canopy they add |
| Levels | **One neighbour** (1 request, RM 2M), **Three neighbours** (3 requests, RM 5M), **The whole neighbourhood** (6 requests, RM 10M, and a passed storm test). Stars: 1 for finishing, 2 on at most ¾ of the budget, 3 on at most half |
| Unlocks | In a game, the large shade trees (RM 800 and up) unlock after level 1 and the fruit trees after level 2. Outside a game nothing is locked |
| Badges | First tree, Grove (100 trees), Native planter, Cool streets, Sponge city, Stormproof, Thrifty, Good neighbour, Council day |
| Proposal | Finishing the last level opens a summary for the council: residents helped, cost, trees, canopy, heat and runoff, with the before-and-after view and a picture one click away |
| Challenge a friend | **Copy code** gives a short code that opens the same place on another device; **Copy my result** gives a line to compare. Nothing is sent anywhere |

The **🚶** button in the top bar walks the map at eye level: drag to look, W A S D or the arrow keys to walk (Shift runs), the on-screen arrows on touch, Esc to leave. There are no collisions, so walls can be walked through.

## Saved plans

| Action | How |
|---|---|
| Save | Type a name (or leave blank for Plan A, B, …) and press **Save**. Same name overwrites |
| Switch | Click a plan in the list; **Real city** removes all bricks. Unsaved bricks need a second click |
| Compare | The table lists Real city, every saved plan, and unsaved bricks side by side; the best value per row is highlighted |
| Radar | Click a column name to draw that plan on the radar in blue |
| Delete | Click **×**, then **Delete?** within 2.5 s |
| Export | **Export plans** downloads `<place>_<size>km_plans.json` with every saved plan for this place |
| Import | **Import plans** reads such a file. It must be for the same place and area size (bricks are grid cells). Scores are recomputed on import; clashing names get " (2)", " (3)"; invalid plans are skipped |

Plans store everything you change, in the browser's localStorage, per place and area size:

| Part | Stored as |
|---|---|
| Bricks | Grid cell, type, floors |
| Terrain (Raise, Lower, Smooth, Flatten) | Runs of changed grid cells, centimetres relative to the terrain as loaded |
| Build | Each placed block's position, size, height, type, colour, rotation |
| Plant, Yard | Each planted tree or shrub's position, shape and species; yard ground covers by 2 m cell |
| Workshop answers | Round (Dream or Reality), ranked items with their reasons, ranked reasons, note, Reality check results, a thumbnail, and greening numbers |
| Bulldoze | Indices of removed OSM buildings and trees, plus each bulldozer circle that cut a road (replayed in order) |

```mermaid
flowchart LR
    load["Load a plan"] --> rewind["Rewind to the city<br/>as loaded"] --> edits["Replay its edits: terrain,<br/>removals, new blocks and plants,<br/>road cuts, yard covers"] --> bricks["Lay bricks"] --> fit["Fit everything<br/>to the terrain"]
```

Removed buildings and trees are matched by index, so if the map data was re-downloaded and differs, those parts are skipped with a warning. Plans saved by earlier versions load with whatever parts they have.

## Missions

**Start** resets the grid to the real city and opens a live goal tracker; the mission is won the moment every goal is met. Goals, difficulty and stars are explained in [Models and indicators](models.md#missions).

**Hints**: the tracker's **Hint** button reveals the next 3 bricks of a plan known to win. Each cell is outlined on the ground with its brick letter (H, T, O, S, P, B) and shown as a pulsing ghost building at the suggested height. A hint clears once that cell holds the suggested brick at that height or taller. Using any hint caps the run at 2 stars.
