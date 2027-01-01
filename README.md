# F1 2026 season dashboard

An interactive dashboard of the 2026 Formula 1 season: championship points, grid and finish positions, qualifying and race pace, tyre strategy and lap times, plus ten key findings.

The page is in Simplified Chinese. Driver, team and circuit names stay in English. It is a single HTML file with the data and Plotly inside, so it also works offline.

## Open the dashboard

Live version: <https://f1-2026-dashboard.pplx.app>

To run it locally, open `docs/index.html` in a browser, or serve it:

```bash
python3 -m http.server 8000 -d docs     # then open http://localhost:8000
```

The race and driver filters apply to every chart that uses them. Each chart also has a menu to see its source, change its settings or export its data as CSV. Changes are not saved when you reload.

## Rebuild it

You need Python 3.11 or newer. There are no packages to install.

```bash
python3 scripts/fetch_data.py     # download, about 7 minutes the first time
python3 scripts/check_data.py     # cross-check both sources and list the gaps
python3 scripts/build_site.py     # write data/derived/*.csv and docs/index.html
```

The CSV files are already in this repository, so you can skip the download.

`fetch_data.py` stays below the rate limits of both APIs and keeps every response in `data/cache/`, which is not committed. Delete that folder to download everything again.

You can pass another season, such as `fetch_data.py 2025`, but this is untested. The gap notes, one tyre correction and the wording of the findings are written for 2026.

## Use the data in R or Python

Fastest median lap time in Baku, clean laps only:

```r
laps <- read.csv("data/derived/laps_flagged.csv")
baku <- subset(laps, round == 15 & is_clean)
head(sort(tapply(baku$lap_time_s, baku$driver_code, median)))
```

```python
import pandas as pd

laps = pd.read_csv("data/derived/laps_flagged.csv")
baku = laps[(laps["round"] == 15) & laps["is_clean"]]
print(baku.groupby("driver_code")["lap_time_s"].median().sort_values().head(6))
```

Join files on `round` plus `driver_number` or `driver_id`. `results.csv` has both.

**Downloaded data, `data/raw/`**

| File | Rows | One row per | Source |
|---|---|---|---|
| `races.csv` | 23 | Race, with the matching OpenF1 `session_key` | Both |
| `results.csv` | 506 | Driver and race: grid, finish, points, status | Jolpica |
| `qualifying.csv` | 501 | Driver and race: Q1, Q2 and Q3 times | Jolpica |
| `sprint_results.csv` | 132 | Driver and sprint | Jolpica |
| `driver_standings.csv` | 527 | Driver after each round | Jolpica |
| `constructor_standings.csv` | 253 | Team after each round | Jolpica |
| `laps.csv` | 26,907 | Lap: lap time, sector times, speeds | OpenF1 |
| `stints.csv` | 1,445 | Tyre stint, before corrections | OpenF1 |
| `pit_stops.csv` | 940 | Pit stop: time in the lane and standing still | OpenF1 |
| `race_control.csv` | 4,172 | Race-control message | OpenF1 |
| `session_drivers.csv` | 506 | Driver and race: names and team colour | OpenF1 |
| `session_result.csv` | 506 | Driver and race, used to check `results.csv` | OpenF1 |
| `fetch_log.csv` | 200 | API request: URL, time and row count | |

**Calculated data, `data/derived/`**

| File | Rows | One row per |
|---|---|---|
| `laps_flagged.csv` | 26,808 | Completed lap, with `is_clean` and `excluded_because` |
| `driver_race_summary.csv` | 506 | Driver and race: positions gained, qualifying gap, race-pace gap |
| `stints_clean.csv` | 1,364 | Tyre stint, corrected |
| `pit_visits.csv` | 937 | Pit visit, with the race situation in `under` |
| `neutral_periods.csv` | 49 | Safety car, virtual safety car, red flag or delayed start |
| `teammates.csv` | 15 | Pair of team-mates |

Columns ending in `_s` are seconds and columns ending in `_pct` are percentages.

## How the numbers are calculated

- **Clean laps** leave out the first lap, in-laps, out-laps, laps under a safety car, virtual safety car or red flag, the first lap after a restart, and laps slower than 125% of the field median on that lap.
- **Race pace** compares each clean lap with the field median on the same lap, which cancels out fuel, weather and track changes. A driver's value is the median of those ratios, with the fastest driver in that race at 0%. It needs at least 10 clean laps.
- **Qualifying gap** is the driver's best time in Q1 to Q3 against the fastest time of the session.
- **Season medians** need at least 5 races.
- **Team-mates** are compared using each race's actual line-up. The qualifying gap uses the last segment both drivers reached. Race results count only when both were classified.

## Checks

`check_data.py` confirms three things:

1. Race and sprint points add up to the official standings after every round.
2. Both APIs agree on every classified finishing position.
3. Tyre stints cover every race lap without holes.

The corrected tyre stints were also compared once with [Track Almanac](https://trackalmanac.com/) on 1 January 2027. 488 of 493 match. The other five:

- Two cars retired on an out-lap, which Track Almanac does not list (round 12 Bearman, round 21 Lindblad).
- One compound is unknown in OpenF1 (round 19 Stroll). Track Almanac lists it as soft.
- Two compounds differ, and the team or engine supplier supports OpenF1: [Mercedes](https://media.mercedes-benz.com/en/article/60594d33-4af4-4a10-bb1e-a3ce5bcb6a45) for Antonelli at Spa and [Honda](https://global.honda/en/F1/race/2026/Bahrain/report/race/) for Alonso at Sepang.

## Known gaps

- Ten race laps have no time: round 12 lap 4 (Lindblad), round 21 lap 1 (Lawson) and round 22 lap 22 (eight drivers). They stay empty.
- Eight entries have no qualifying time.
- 248 of 937 pit visits have no stationary time, so the page does not rank pit stops.
- Tyre stints in OpenF1 have three kinds of error. They end one lap early in rounds 1, 5 and 6, have the wrong stop laps for 21 of 22 cars in round 16, and often split one tyre set in two in rounds 6, 15 and 19. `stints_clean.csv` rebuilds them from the out-laps, which changes the stints of 116 of 497 cars.
- OpenF1 lists one tyre set too many for Piastri in round 16. It is removed, following [McLaren's comments after the race](https://www.formula1.com/en/latest/article/what-the-teams-said-race-day-in-bahrain-2026.4kwHL7ygJLqVlSMHhAj6ce).
- Nine pit stops in round 1 have the wrong lap number in `pit_stops.csv`. `pit_visits.csv` has the corrected laps.
- Jolpica does not mark pit-lane starts. Those drivers appear at the back of the grid.
- Sprints count towards points only. There is no sprint lap or tyre data.
- The Sakhir and Jeddah races were cancelled, so the season has 23 rounds. The Bahrain Grand Prix (round 16) was held at Sepang.
- Line-ups changed: Lawson drove for Red Bull and Tsunoda for Racing Bulls in rounds 12 to 14. At Haas, Hirakawa (round 19) and Camara (rounds 20 to 23) replaced Ocon.

## Project structure

| Path | Contents |
|---|---|
| `docs/index.html` | The finished page |
| `data/raw/`, `data/derived/` | CSV files |
| `scripts/fetch_data.py` | Download with cache and rate limits |
| `scripts/process.py` | Clean laps, race pace, tyre stints, pit visits |
| `scripts/findings.py` | The ten key findings, calculated from the data |
| `scripts/check_data.py` | Data checks |
| `scripts/build_site.py` | Combines everything into one HTML file |
| `src/` | Page template, styles, chart code and Plotly |

## Sources and licences

- [Jolpica-F1](https://github.com/jolpica/jolpica-f1): results, qualifying and standings.
- [OpenF1](https://openf1.org/): laps, tyre stints, pit stops, race-control messages and team colours.
- Both are licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), for non-commercial use only. The CSV files and the page are under the same licence.
- [Plotly.js](https://github.com/plotly/plotly.js) is under the MIT licence.

This is an unofficial project with no connection to Formula 1, the FIA or any team.
