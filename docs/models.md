# Models and indicators

How RealTerra turns a 3D scene into numbers. Every model here is deliberately simple, so a workshop can see cause and effect at once. They are planning sketches for discussion, not engineering estimates; [Future work](future-work.md#models) lists how each could be calibrated.

[← Back to README](../README.md)

```mermaid
flowchart LR
    subgraph inputs["What the scene holds"]
        b["Buildings<br/>footprint × floors × type"]
        k["Planning bricks<br/>type × floors"]
        t["Trees and shrubs<br/>species × size"]
        y["Yard covers<br/>by 2 m cell"]
        r["Roads, rail,<br/>parking, water"]
        s["Transit stops<br/>+ timetables"]
    end
    subgraph grid["40 × 40 planning grid"]
        pop["Residents · jobs ·<br/>floor area by use"]
    end
    subgraph raster["256 × 256 greening raster"]
        cov["Canopy · paving ·<br/>cover shares"]
    end
    b & k --> pop
    s --> pop
    t & y & r & b --> cov
    pop --> six["Six city scores<br/>(0–100)"]
    pop --> trips["Commute sample<br/>→ commuters on roads"]
    cov --> green["Canopy · heat ·<br/>runoff · water · cost"]
    six & green --> dash["Dashboard · radar ·<br/>missions · Reality checks"]
```

## People and floor area

- Residents and jobs come from building floor area (footprint × floors) and building type. Rough estimates only.
- A planning brick clears the real buildings in its cell and puts in its own floor area; **Restore real** brings them back.

## The six city scores

Planning mode follows MIT Media Lab's CityScope. Bricks: Housing, Residential tower, Office, Shops & services, Park, Transit hub, Restore real. Floors is the brick variable.

| Score | How it is scored (0–100) |
|---|---|
| Density | Residents + jobs per hectare, full marks at 250 |
| Diversity | Shannon entropy of homes / work / shops / green within 400 m, weighted by activity |
| Proximity | Share of residents within a 500 m walk of shops, a park, transit and jobs (fades to 0 at 1.5 km), measured along streets and paths (see [Walking distance](#walking-distance)). Transit counts by how often it runs |
| Green space | Green m² per resident, full marks at 9 m² |
| Jobs–housing balance | Jobs per working resident; 1.0 scores 100, 4× off in either direction scores about 20 |
| Sustainable mobility | Share of sampled commutes on foot (≤ 1.2 km) or transit; in-commuters from outside mostly drive. The chance of taking transit grows with how often the stops at both ends are served |

Every score and greening figure has an **ⓘ** button that opens what it measures, the data behind it and how far to trust it (low or medium confidence), so a workshop can question a number instead of taking it on trust.

Overlays project onto the terrain: land use, shade, heat, density, access, diversity, traffic, transit.

## Walking distance

Distances to shops, parks, stops and jobs follow the walk network, not a straight line. Each 50 m planning cell links to a neighbour where a walkable road or path runs from one into the other, and across open ground where neither cell holds a barrier: water or sea, a railway, a river or a motorway (bridges excepted). Distances are then found with Dijkstra's algorithm over those links. A dry cell with no link at all (a barrier and no path) joins one linked neighbour, so the people in it are not cut off, without opening a way across the barrier.

```mermaid
flowchart LR
    paths["Walkable roads<br/>and paths (OSM)"] -->|"cells they run between"| links["Cell links"]
    open["Open ground<br/>with no barrier"] -->|"all 8 neighbours"| links
    barrier["Water · rail · rivers ·<br/>motorways"] -.->|"no open-ground link"| links
    links --> dij["Dijkstra from every<br/>shop, park, stop, job cell"]
    dij --> prox["Proximity · Missions ·<br/>transit within 500 m"]
```

Distances step from cell centre to cell centre, so they are accurate to about one cell (50 m on a 2 km map). Garden fences and walls are not treated as barriers at this scale.

## Who is left out

Averages can rise while some streets are left behind. The Dashboard shows the fifth of residents who are worst off, next to the average resident:

| Row | The worst-off fifth is |
|---|---|
| Proximity | The residents with the lowest proximity |
| Canopy | The residents whose cells have the least tree canopy |
| Heat | The residents in the hottest cells, shown as °C above the area as a whole (canopy and paving in their 50 m cell, with the heat coefficients below) |

## How sure the scores are

**Test the guesses (±20%)** makes each guess 20% lower and higher, scores the plan again, and lists the scores that move by a point or more:

| Guess | What changes |
|---|---|
| Residents per m² of floor | Residents in every cell |
| Jobs per m² of floor | Jobs in every cell |
| Floors per building | All floor area: residents, jobs, homes, work, shops, energy |
| Green area | Parks, grass and woodland |

On a 2 km test site, residents and jobs per m² each move Balance by about 13 points and Mobility by 6–10, while green area moves almost nothing. Balance and Mobility therefore depend most on the floor-area rates, which is why calibrating them (M4) matters. The radar compares the current plan with the baseline (the real city as loaded; **Set current plan as baseline** resets it).

## Commutes and traffic

```mermaid
flowchart LR
    home["Sampled resident<br/>at home cell"] --> job["Pick a job cell<br/>(gravity by distance)"]
    job --> d{"Distance"}
    d -->|"≤ 1.2 km"| walk["Walk"]
    d -->|"> 1.2 km"| tr{"Transit chance =<br/>√(service at home ×<br/>service at work)"}
    tr -->|yes| pt["Transit"]
    tr -->|no| car["Drive"]
    car --> route["A* on the car network<br/>(one-way streets obeyed)"]
    walk --> route2["A* on footways<br/>and pavements"]
    route & route2 --> load["Road loads ·<br/>traffic overlay ·<br/>commuters drawn"]
```

Each commuter drives a loop, out on the quickest route and back on its own route. Trips start and end in the largest part of the network that can be driven both ways, so roads cut off at the map edge do not strand them. Road traffic is modelled from this sample only; there is no open real-time road traffic feed for Malaysia yet.

## Public transport service

For places in Malaysia, the open timetables covering the area (Prasarana, KTMB, myBAS) give each stop its weekday morning-peak departures an hour (07:00–09:00, both directions). Its **service level** is that number over 12, capped at 1: a stop served every 10 minutes each way counts fully, one served twice an hour counts about a sixth.

| Used for | How |
|---|---|
| Proximity | Transit access is the best service level within reach, fading with walking distance like shops and parks |
| Commute mode | Trips longer than 1.2 km go by transit with a probability equal to the geometric mean of the service levels near home and work |
| Missions | "Car-light commute" and "Fifteen-minute city" treat a place as lacking transit when its best stop within 500 m has a service level under 0.5 |
| Transit hub brick | Counts as full service. Real stops stay when a brick is laid over them |

Places without a timetable feed keep the simpler rule: every OpenStreetMap stop counts as full service.

## Greening indicators

Recomputed after every edit on a 256 × 256 raster of the area (water excluded).

| Indicator | How it is estimated |
|---|---|
| Tree canopy | Each tree's crown area (species crown radius × size) over the land it covers; the meter shows progress to 30%, the "30" of the 3-30-300 rule |
| Paved ground | Building footprints, parking areas and road and rail ribbons at their mapped widths; planning bricks use their coverage plus 35% of the rest |
| Afternoon heat | Change against the real city: −0.06 °C per point of canopy, +0.04 °C per point of paving. Shown with a range from −0.03 to −0.10 and +0.02 to +0.06 (about ±50%, a placeholder until M1) |
| Storm runoff | Rational method for a 50 mm storm: 0.9 of the rain on paving, 0.25 elsewhere, up to 15% held back under full canopy; yard covers use their own share. Shown with a range over the textbook coefficients: paving 0.70–0.95, open ground 0.10–0.35 |
| Irrigation | New trees and shrubs by species, yard covers by area, new park bricks at 0.5 L/m² a day |
| Greening cost | New plants by species, yard covers by area, new park bricks at RM 40/m² |
| 20-year cost | Greening cost plus 18 years of upkeep: RM 60 a tree, RM 40 a palm, RM 5 a shrub a year; yard covers RM 1–8/m² a year; park bricks RM 3/m² a year (placeholders) |
| Tree carbon | From tree cover: 7.69 kg of carbon stored and 0.28 kg taken up a year per m² (US urban averages, Nowak et al. 2013), × 44/12 for CO₂. Tropical trees grow faster, so read it as a floor |
| Habitat links | Raster cells at least 30% under canopy are habitat; patches less than about 30 m apart count as one. Effective mesh size (Jaeger 2000), ΣA² ÷ land area, is the size of patch a random point sits in, so it drops when cover is lost or broken up. Also shows the patch count and the largest patch |

The Dashboard also shows **Hottest day this week**: the MET forecast's highest maximum, and that temperature with the plan's estimated heat change applied.

```mermaid
flowchart LR
    canopy["Canopy %"] -->|"−0.06 °C per point"| heat["Afternoon heat change"]
    paved["Paved %"] -->|"+0.04 °C per point"| heat
    paved -->|"runoff share 0.9"| runoff["Runoff from a 50 mm storm"]
    other["Other ground"] -->|"runoff share 0.25"| runoff
    canopy -->|"holds back up to 15%"| runoff
    heat --> hot["Hottest forecast day<br/>+ plan's change"]
```

## Plant palette and ground covers

The palette follows the climate: a tropical list below 23.5° latitude, a temperate one above. Water is litres a day while establishing or in a dry spell; cost covers buying, planting and two years of care. These are planning placeholders, to be replaced with local council or nursery figures.

| Plant (tropical list) | Kind | Shade | Food | Native to Malaysia | Water L/day | Cost RM |
|---|---|---|---|---|---|---|
| Rain tree (*Samanea saman*) | Shade tree | ●●● | | no | 40 | 900 |
| Angsana (*Pterocarpus indicus*) | Flowering | ●●● | | yes | 30 | 800 |
| Tembusu (*Fagraea fragrans*) | Shade tree | ●● | | yes | 15 | 700 |
| Yellow flame (*Peltophorum pterocarpum*) | Flowering | ●● | | yes | 20 | 600 |
| Sea almond (*Terminalia catappa*) | Shade tree | ●●● | | yes | 20 | 600 |
| Mango, durian, rambutan | Fruit tree | ●● | yes | mango no, others yes | 30–40 | 250–450 |
| Coconut palm | Palm | ● | yes | yes | 30 | 350 |
| Pandan, hibiscus, bougainvillea | Shrub | | pandan | pandan only | 4–8 | 20–40 |

| Ground cover | Runoff share | Water L/m²/day | Cost RM/m² |
|---|---|---|---|
| Lawn | 25% | 4 | 15 |
| Flower bed | 20% | 3 | 40 |
| Vegetable bed | 20% | 5 | 30 |
| Rain garden | 2% | 0 | 120 |
| Mulch / soil | 30% | 0 | 10 |
| Paving | 90% | 0 | 90 |

## Flooding

A bathtub model: the water level slider raises a flat surface, and every building whose lowest ground point is below it counts as flooded. There is no flow, rainfall or drainage in this model. When a place loads, the bogus pits that elevation tiles contain (some over 100 m deep in flat cities) are filled to their spill height (priority flood, Barnes et al. 2014); real basins up to a set depth are kept.

## Missions

The **Missions** tab offers goals generated from each place's real-city scores. For each mission a simple rule-based "witness" plan is simulated off-screen (`Planner.simulate`, no 3D changes). The main target is 70% of the witness's gain, and side goals are relaxed only as far as the witness needs, so every mission is winnable within its brick budget.

```mermaid
flowchart LR
    real["Real-city scores"] --> pick{"Score below<br/>threshold?"}
    pick -->|yes| w["Simulate a witness plan<br/>off-screen"]
    w --> gain{"Witness gains<br/>≥ 3 points?"}
    gain -->|no| skip["Mission skipped"]
    gain -->|yes| set["Target = 70% of the gain;<br/>side goals relaxed only<br/>as far as the witness needs"]
    set --> diff["Easy ≤ 6 · Medium ≤ 15 ·<br/>Hard above"]
```

| Mission | Appears when | Main goal | Must also hold |
|---|---|---|---|
| Balance homes and jobs | Balance < 90 | Jobs–housing balance up | Green area (ha) not reduced |
| Green lungs | Green < 85 | Green space up | Residents within 3% |
| Car-light commute | Mobility < 90 | Sustainable mobility up | Commute CO₂ down 10% (when reachable) |
| Fifteen-minute city | Proximity < 90 | Proximity up | Residents within 3%, diversity kept |
| Grow without sprawl | Has residents | Residents up | Green area kept, mobility kept |
| Found a town | Under 200 residents | Residents up | Proximity ≥ 60 |

Stars: 1 for winning, 2 for using at most ¾ of the brick budget, 3 for at most half. The **Hint** button reveals the next 3 bricks of the witness plan as ghost buildings on the ground; using any hint caps the run at 2 stars.
