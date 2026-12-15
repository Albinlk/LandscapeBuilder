# Workshops and research

RealTerra is built for group sessions on tablets: a facilitator's laptop serves the app, participants design in two rounds, and the app can record what they do with consent.

[← Back to README](../README.md)

> **Concept demo mode is on** (`demo: true` in `js/study.js`). The consent screen says plainly that this is not a research study and has no ethics approval. Sessions, CSV rows and export file names are marked as demo data.

## A session from start to finish

```mermaid
flowchart TD
    prep["Day before: serve the app,<br/>open the place on every tablet"] --> consent{"Recording<br/>this session?"}
    consent -->|yes| cs["Consent screen ·<br/>participant code"]
    consent -->|no| play["Play without recording"]
    cs --> dream
    play --> dream
    dream["Dream round<br/>scores hidden, optional timer"] --> why["Finish → why<br/>rank up to 5 items,<br/>up to 3 reasons each"]
    why --> reality["Reality round<br/>same design, scores on,<br/>live checks"]
    reality --> compare["Compare<br/>Real city · Dream · Reality"]
    compare --> present["Present plans<br/>or Gallery"]
    present --> survey["Finish and survey<br/>SUS + engagement"]
    survey --> export["Export JSON + CSV<br/>before the next participant"]
    export --> fac["Facilitator view<br/>merges every tablet's files"]
```

## Setting up tablets

```bash
python serve.py 5173 --lan
```

The server then also accepts devices on the same Wi-Fi and prints the address to open on them (for example `http://192.168.1.23:5173`). Other printed addresses are usually virtual adapters (WSL, Hyper-V) that tablets cannot reach. Windows may ask to let Python through the firewall: allow it on **Private** networks only. Anyone on the network can open the app while the server runs, so use a network you trust.

```mermaid
flowchart LR
    laptop["Facilitator laptop<br/>serve.py --lan"] -->|"app files"| t1["Tablet 1"]
    laptop --> t2["Tablet 2"]
    laptop --> t3["Tablet …"]
    net(("Internet")) -->|"three.js, map tiles,<br/>elevation, OSM,<br/>data.gov.my"| t1 & t2 & t3
```

| Check | Why |
|---|---|
| Use the same address every time | Plans and research data are stored per address in each browser. If the laptop gets a new IP, the tablets see an empty app (the old data is still there under the old address) |
| Open the place on every tablet the day before | Map data downloads take 30–90 s; afterwards each tablet loads the place in under a second from its own cache |
| Keep internet on | three.js, Leaflet, map tiles and elevation still come from the internet; only the app itself is served by the laptop |
| Keep live buses on one screen | All tablets share data.gov.my's limit of 4 requests a minute per API |
| Export after each participant | Research data lives in the tablet's browser until exported |

## Workshop rounds

The **Workshop** tab runs sessions in the style of the Dream Garden Game (Kokroko et al., 2026, *Journal of Participatory Research Methods*).

| Feature | What it does |
|---|---|
| Dream round | Resets to the real city and hides every score, overlay and mission. Players build what they wish for. An optional timer (10–45 min) counts down in the round tracker |
| Finish → why | Players rank up to 5 of the things they placed (bricks, species, covers), pick up to 3 reasons for each from 12 icon tags (shade, cooling, food, beauty, memories, safety, water, wildlife, play, walking, jobs, homes), then rank the reasons and may add a note |
| Reality round | Loads the Dream with scores on. Live checks: greening cost and irrigation within 60% of the Dream's (at least RM 50k and 2 m³ a day), canopy not below and runoff not above the real city, no city score more than 5 points below it |
| Compare | Real city, Dream and Reality side by side, with what was kept, dropped and added, which checks passed, and both sets of ranked reasons |
| Saving any plan | Asks for up to 3 ranked reasons and a note (or Skip). Plans also keep a thumbnail, their items, round and greening numbers |
| Present plans | Hides the editing panels and steps through saved plans (◀ ▶ or arrow keys) with a slowly turning camera, each plan's reasons, top choices and greening numbers |
| Gallery | Thumbnail cards of all plans; a card starts the presentation there |
| Paper board | Prints a north-up map with the 40 × 40 grid (columns A–AN, rows 1–40), scale bar and legend; a sheet of cut-out bricks, plants and covers; and a ranking worksheet. "Save as PDF" in the print dialog keeps a file |

## Research sessions

**Start a research session…** shows an information and consent screen first.

| Step | Detail |
|---|---|
| Consent | Researcher, contact and ethics reference; what participants will do and for how long; what is recorded; anonymity; storage, retention and who sees the data; voluntary participation and any reward; withdrawal on the device and, after export, by giving the code before a date; risks and benefits; a request not to write names or addresses. A random participant code (editable), optional group code, age band and garden question. An optional box for audio recording of the presentation. Under-18s need a parent or guardian box ticked. **Play without recording** records nothing. The screen reminds participants that a paper consent form is also signed |
| Recording | Place, tool changes, tab and overlay clicks, every edit (tool and counts), undo/redo, saved plans with scores, greening, ranked items and reasons, round starts and ends, mission starts and wins, language changes, presentations, prints. Times are seconds from the start. Each session stores the consent version, ethics reference and audio choice. A red badge in the top bar shows the code |
| Survey | **Finish and survey**: the 10 System Usability Scale items (scored 0–100), 4 engagement items on a 5-face scale, and 2 open questions, with a reminder not to write names or addresses |
| Export | All data as JSON, plus CSV files of plans and reasons, survey answers, and the event log |
| Facilitator view | Merges sessions stored on this device with session files from other devices: participants, mean SUS, reasons and top-20 choices weighted by rank, Dream vs Reality averages, engagement, and a per-participant table; exports the combined set |
| Withdraw | **Delete my data** removes the current participant's records from this device |

Data stays in this browser's localStorage until exported. Clearing site data deletes it, so export after each session.

### From demo to a formal study

```mermaid
flowchart LR
    a["Ethics approval<br/>obtained"] --> b["Set demo: false<br/>in js/study.js"] --> c["Fill in title, researcher,<br/>institution, contact, ethics ref,<br/>storage, retention, withdraw-by,<br/>reward"] --> d["Check the consent screen:<br/>no '[to be filled in]' left"] --> e["Pilot with 2–3 people,<br/>check the exports"]
```

Blank fields appear on the consent screen as "[to be filled in]", with a red note for the facilitator listing what is missing.
