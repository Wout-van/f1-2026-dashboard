"""Turn data/raw/*.csv into analysis tables (data/derived/*.csv) and one dict for the website.

Usage:  python scripts/process.py
"""
import csv
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parent.parent
RAW, DERIVED = ROOT / "data" / "raw", ROOT / "data" / "derived"

# Short English labels where the API names are long or unfamiliar.
CIRCUITS = {"Catalunya": "Barcelona", "Monte Carlo": "Monaco", "Spielberg": "Red Bull Ring",
            "Spa-Francorchamps": "Spa", "Kuala Lumpur": "Sepang", "Yas Marina Circuit": "Yas Marina"}
TEAMS = {"red_bull": "Red Bull", "rb": "Racing Bulls", "haas": "Haas", "alpine": "Alpine",
         "cadillac": "Cadillac"}

# Reasons to drop a lap from pace analysis, stored as bit flags so they can be combined.
FIRST, PIT_IN, PIT_OUT, SC, VSC, RED, RESTART, DELAY, SLOW = 1, 2, 4, 8, 16, 32, 64, 128, 256
FLAG_NAMES = {FIRST: "first_lap", PIT_IN: "pit_in", PIT_OUT: "pit_out", SC: "safety_car",
              VSC: "virtual_safety_car", RED: "red_flag", RESTART: "restart_lap",
              DELAY: "delayed_start", SLOW: "abnormally_slow"}
VSC_END_DELAY = timedelta(seconds=15)     # the track goes green 10-15 s after "VSC ENDING"
MIN_CLEAN_LAPS = 10                       # fewer clean laps than this: no race-pace value
SLOW_LIMIT = 1.25                         # slower than 125% of the field median: damage or a stoppage
# Tyre sets OpenF1 lists but that were not raced: (round, driver number, stint number).
# Round 16, Piastri: he ran hard-hard-medium after the safety car (McLaren quotes on formula1.com).
EXTRA_SETS = {(16, 81, 6)}


def load(name):
    with open(RAW / f"{name}.csv", encoding="utf-8") as file:
        return list(csv.DictReader(file))


def save(name, rows):
    DERIVED.mkdir(parents=True, exist_ok=True)
    with open(DERIVED / f"{name}.csv", "w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=list(rows[0]), lineterminator="\n")
        writer.writeheader()
        for row in rows:                                   # TRUE/FALSE loads as a logical in R and pandas
            writer.writerow({k: str(v).upper() if isinstance(v, bool) else v for k, v in row.items()})
    print(f"derived/{name}.csv: {len(rows)} rows")


def group(rows, *keys):
    """Group rows by one or more columns; round and driver numbers become integers."""
    groups = defaultdict(list)
    for row in rows:
        key = tuple(int(row[k]) if k in ("round", "driver_number") else row[k] for k in keys)
        groups[key if len(key) > 1 else key[0]].append(row)
    return groups


def seconds(text):
    """'1:24.073' -> 84.073"""
    if not text:
        return None
    minutes, _, rest = text.rpartition(":")
    return round(int(minutes or 0) * 60 + float(rest), 3)


def when(text):
    return datetime.fromisoformat(text) if text else None


# ---------------------------------------------------------------- neutralised periods

def neutral_periods(messages, lead, race_end):
    """Race-control messages -> [start, end, kind] periods.

    lead maps lap number -> moment the race leader started that lap.
    """
    gaps = {n: (lead[n + 1] - lead[n]).total_seconds() for n in lead if n + 1 in lead}

    def next_lead_lap(moment):
        return min((t for t in lead.values() if t > moment), default=race_end)

    def first_racing_lap(moment):
        """First leader lap after `moment` that runs at normal speed again."""
        for n in sorted(gaps):
            following = [gaps[m] for m in range(n + 1, n + 4) if m in gaps]
            if lead[n] > moment and following and gaps[n] < 1.15 * min(following):
                return lead[n]
        return race_end

    periods, stopped = [], False
    for row in messages:
        text, moment = row["message"], when(row["date"])
        if moment < lead[1] or moment > race_end:
            continue
        is_open = periods and periods[-1][1] is None
        if text == "SAFETY CAR DEPLOYED":
            if is_open:
                periods[-1][1] = moment                    # a VSC became a full safety car
            periods.append([moment, None, SC])
        elif text == "SAFETY CAR IN THIS LAP" and is_open:
            periods[-1][1] = next_lead_lap(moment)         # racing resumes at the line
        elif text == "VSC DEPLOYED":
            periods.append([moment, None, VSC])
        elif text == "VSC ENDING" and is_open:
            periods[-1][1] = moment + VSC_END_DELAY
        elif text.startswith("RED FLAG"):
            if is_open:
                periods[-1][1] = moment
            periods.append([moment, None, RED])
            stopped = True
        elif row["category"] == "SessionStatus" and text == "SESSION STARTED" and stopped:
            periods[-1][1] = first_racing_lap(moment)      # covers out-laps and the grid wait
            stopped = False
        elif text == "STANDING START" and not any(p[2] == RED for p in periods):
            periods.append([lead[1], next_lead_lap(moment), DELAY])       # laps run before the start
    return [[start, end or race_end, kind] for start, end, kind in periods]


# ---------------------------------------------------------------- laps

def flag_laps(laps, control, results):
    """Attach a flag bitmask to every completed race lap. Returns laps, periods and in-laps."""
    flagged, periods, in_laps = {}, {}, {}
    completed = {(int(r["round"]), int(r["driver_number"])): int(r["laps"]) for r in results}
    control = group(control, "round")
    for rnd, rows in group(laps, "round").items():
        race_laps = max(n for (r, _), n in completed.items() if r == rnd)
        rows = [r for r in rows if int(r["lap_number"]) <= race_laps]     # drop cool-down laps
        lead = {}
        for row in rows:
            n, start = int(row["lap_number"]), when(row["date_start"])
            if start and (n not in lead or start < lead[n]):
                lead[n] = start
        last = [when(r["date_start"]) + timedelta(seconds=float(r["lap_duration"])) for r in rows
                if int(r["lap_number"]) == race_laps and r["date_start"] and r["lap_duration"]]
        periods[rnd] = neutral_periods(control[rnd], lead, max(last))

        for number, own in group(rows, "driver_number").items():
            # The lap before every pit-out lap is an in-lap. This is more reliable than
            # pit_stops.lap_number, which is wrong for several stops in round 1.
            stops = sorted(int(r["lap_number"]) - 1 for r in own
                           if r["is_pit_out_lap"] == "TRUE" and int(r["lap_number"]) > 1)
            in_laps[rnd, number] = stops
            out, restarts = {}, [end for _, end, kind in periods[rnd] if kind in (RED, DELAY)]
            for row in sorted(own, key=lambda r: int(r["lap_number"])):
                n, start = int(row["lap_number"]), when(row["date_start"])
                time = float(row["lap_duration"]) if row["lap_duration"] else None
                flag = FIRST if n == 1 else 0
                if n in stops:
                    flag |= PIT_IN
                if n - 1 in stops:
                    flag |= PIT_OUT
                if start and time:
                    end = start + timedelta(seconds=time)
                    for p_start, p_end, kind in periods[rnd]:
                        if start < p_end and end > p_start:               # lap overlaps the period
                            flag |= kind
                    if restarts and start >= restarts[0]:
                        flag |= RESTART                                   # standing restart lap
                        restarts.pop(0)
                # Keep only laps the official classification counts as completed.
                if n <= completed.get((rnd, number), 0):
                    out[n] = {"time": time, "flag": flag}
            flagged[rnd, number] = out

        for n, times in clean_laps(flagged, rnd).items():
            for number, time in times.items():
                if time > SLOW_LIMIT * median(times.values()):
                    flagged[rnd, number][n]["flag"] |= SLOW
    return flagged, periods, in_laps


def clean_laps(flagged, rnd):
    """{lap number: {driver number: lap time}} for laps without any flag."""
    by_lap = defaultdict(dict)
    for (r, number), laps in flagged.items():
        if r == rnd:
            for n, lap in laps.items():
                if lap["time"] and not lap["flag"]:
                    by_lap[n][number] = lap["time"]
    return by_lap


def relative_pace(flagged, rnd):
    """Race pace per driver: median of (lap time / field median on the same lap) - 1.

    Comparing within one lap number removes fuel load, track evolution and weather.
    """
    by_lap = clean_laps(flagged, rnd)
    ratios = defaultdict(list)
    for times in by_lap.values():
        if len(times) >= 5:                                # need a meaningful field median
            middle = median(times.values())
            for number, time in times.items():
                ratios[number].append(time / middle - 1)
    pace = {d: median(v) for d, v in ratios.items() if len(v) >= MIN_CLEAN_LAPS}
    fastest = min(pace.values())
    return {d: ((1 + p) / (1 + fastest) - 1) * 100 for d, p in pace.items()}


# ---------------------------------------------------------------- tyres and pit stops

def clean_stints(rows, stops, laps_done, race_laps, retired):
    """Rebuild stints: tyre order from OpenF1, lap boundaries from the in-laps.

    OpenF1 stints end one lap early in rounds 1, 5 and 6, have wrong stop laps for most cars in
    round 16, and sometimes split one tyre set in two. The order of the sets is right (except
    for EXTRA_SETS), so the k-th set is assigned to the k-th segment between pit stops.
    """
    last_lap = min(laps_done + retired, race_laps)         # a retired car runs part of one more lap
    rows = sorted(rows, key=lambda r: int(r["stint_number"]))
    rows = [r for r in rows if int(r["lap_start"]) <= race_laps and
            (int(r["round"]), int(r["driver_number"]), int(r["stint_number"])) not in EXTRA_SETS]
    non_empty = [r for r in rows if int(r["lap_end"]) >= int(r["lap_start"])]
    sets = next((c for c in (non_empty, rows) if len(c) == len(stops) + 1),
                non_empty[-(len(stops) + 1):])             # extra sets were swapped before the start
    stints = []
    for row, start, end in zip(sets, [1] + [n + 1 for n in stops], stops + [last_lap]):
        age = int(row["tyre_age_at_start"] or 0)
        previous = stints[-1] if stints else None
        if previous and previous["compound"] == row["compound"] \
                and age == previous["age"] + previous["end"] - previous["start"] + 1:
            previous["end"] = end                          # same tyres: only drove through the pits
        elif end >= start:
            stints.append({"compound": row["compound"], "start": start, "end": end, "age": age})
    return stints


def pit_visits(in_laps, pits, laps, periods):
    """Every pit visit with its durations and the race situation when the car came in."""
    starts = defaultdict(dict)
    for row in laps:
        if row["date_start"]:
            starts[int(row["round"]), int(row["driver_number"])][int(row["lap_number"])] = \
                when(row["date_start"])
    timed = {}
    for pit in pits:                                       # pit["date"] is the pit-exit time
        key, moment = (int(pit["round"]), int(pit["driver_number"])), when(pit["date"])
        begun = [n for n, start in starts[key].items() if start <= moment + timedelta(seconds=3)]
        if begun:                                          # skip rows logged before the race
            timed[key + (max(begun) - 1,)] = pit
    visits = []
    for (rnd, number), stops in in_laps.items():
        for lap in stops:
            pit = timed.get((rnd, number, lap), {})
            lane = float(pit["lane_duration"]) if pit.get("lane_duration") else None
            out = when(pit["date"]) if pit else starts[rnd, number][lap + 1]
            entry = out - timedelta(seconds=lane or 0)
            kinds = [k for start, end, k in periods[rnd] if start <= entry < end]
            visits.append({
                "round": rnd, "driver_number": number, "lap": lap, "lane_s": lane,
                "stop_s": float(pit["stop_duration"]) if pit.get("stop_duration") else None,
                "under": "red_flag" if RED in kinds else "safety_car" if SC in kinds
                         else "virtual_safety_car" if VSC in kinds else "green"})
    return visits


# ---------------------------------------------------------------- everything together

def build():
    results, qualifying = load("results"), load("qualifying")
    races, laps = load("races"), load("laps")
    for race in races:
        race["short"] = CIRCUITS.get(race["circuit_short_name"], race["circuit_short_name"])
    flagged, periods, in_laps = flag_laps(laps, load("race_control"), results)
    visits = pit_visits(in_laps, load("pit_stops"), laps, periods)
    colours = {r["driver_number"] + "|" + r["round"]: r["team_colour"]
               for r in load("session_drivers")}
    stint_rows = group(load("stints"), "round", "driver_number")

    teams, drivers = {}, {}
    for r in results:
        teams.setdefault(r["constructor_id"], {
            "name": TEAMS.get(r["constructor_id"], r["constructor_name"]),
            "color": "#" + colours[r["driver_number"] + "|" + r["round"]]})
        drivers.setdefault(r["driver_id"], {
            "code": r["driver_code"], "number": int(r["driver_number"]), "name": r["driver_name"],
            "last": r["driver_name"].split()[-1], "teams": defaultdict(int)})
        drivers[r["driver_id"]]["teams"][r["constructor_id"]] += 1

    quali = {}
    for rnd, rows in group(qualifying, "round").items():
        best = {r["driver_id"]: min(filter(None, map(seconds, (r["q1"], r["q2"], r["q3"]))),
                                    default=None) for r in rows}
        pole = min(filter(None, best.values()))
        for r in rows:
            quali[rnd, r["driver_id"]] = {
                "position": int(r["position"]), "q": [seconds(r[s]) for s in ("q1", "q2", "q3")],
                "gap": (best[r["driver_id"]] / pole - 1) * 100 if best[r["driver_id"]] else None}

    table = []                                             # one row per driver and race
    for rnd, rows in group(results, "round").items():
        pace, race_laps = relative_pace(flagged, rnd), max(int(r["laps"]) for r in rows)
        for r in rows:
            number = int(r["driver_number"])
            clean = [lap["time"] for lap in flagged.get((rnd, number), {}).values()
                     if lap["time"] and not lap["flag"]]
            q = quali.get((rnd, r["driver_id"]), {})
            started = r["status"] != "Did not start"
            table.append({
                "round": rnd, "driver_id": r["driver_id"], "team_id": r["constructor_id"],
                "number": number, "grid": int(r["grid"]), "finish": int(r["position"]),
                "classified": r["position_text"].isdigit(), "started": started,
                "status": r["status"], "points": float(r["points"]), "laps": int(r["laps"]),
                "time_ms": int(r["race_time_ms"]) if r["race_time_ms"] else None,
                "quali_position": q.get("position"), "quali_gap": q.get("gap"), "q": q.get("q"),
                "pace_gap": pace.get(number), "clean_laps": len(clean),
                "median_clean": median(clean) if clean else None,
                "stints": clean_stints(stint_rows.get((rnd, number), []), in_laps.get((rnd, number), []),
                                       int(r["laps"]), race_laps, r["status"] == "Retired")
                          if started else []})

    return {"races": races, "teams": teams, "drivers": drivers, "table": table, "laps": flagged,
            "periods": periods, "visits": visits, "sprints": load("sprint_results"),
            "driver_standings": load("driver_standings"),
            "team_standings": load("constructor_standings"), "fetch_log": load("fetch_log")}


def teammates(table):
    """Head-to-head per team and driver pair, using each race's actual line-up."""
    pairs = defaultdict(list)
    for (rnd, team), rows in group(table, "round", "team_id").items():
        if len(rows) == 2:
            a, b = sorted(rows, key=lambda r: r["driver_id"])
            pairs[team, a["driver_id"], b["driver_id"]].append((a, b))
    out = []
    for (team, a_id, b_id), duels in pairs.items():
        timed = [(a, b) for a, b in duels if a["quali_gap"] is not None and b["quali_gap"] is not None]
        finished = [(a, b) for a, b in duels if a["classified"] and b["classified"]]
        paced = [a["pace_gap"] - b["pace_gap"] for a, b in duels
                 if a["pace_gap"] is not None and b["pace_gap"] is not None]
        q_gap = []
        for a, b in timed:                                 # compare in the last segment both reached
            both = [(x, y) for x, y in zip(a["q"], b["q"]) if x and y]
            if both:
                q_gap.append((both[-1][0] / both[-1][1] - 1) * 100)
        out.append({
            "team_id": team, "driver_a": a_id, "driver_b": b_id, "races": len(duels),
            "quali_a": sum(a["quali_position"] < b["quali_position"] for a, b in timed),
            "quali_b": sum(a["quali_position"] > b["quali_position"] for a, b in timed),
            "race_a": sum(a["finish"] < b["finish"] for a, b in finished),
            "race_b": sum(a["finish"] > b["finish"] for a, b in finished),
            "quali_gap_pct": round(median(q_gap), 3) if q_gap else None,
            "pace_gap_pct": round(median(paced), 3) if paced else None,
            "pace_races": len(paced)})
    return sorted(out, key=lambda r: -r["races"])


def write_derived(data):
    """Save the processed tables so they can be reused in R or Python."""
    code = {d["number"]: d["code"] for d in data["drivers"].values()}
    save("laps_flagged", [
        {"round": rnd, "driver_number": number, "driver_code": code[number], "lap": n,
         "lap_time_s": lap["time"], "is_clean": bool(lap["time"]) and not lap["flag"],
         "excluded_because": "|".join(FLAG_NAMES[f] for f in FLAG_NAMES if lap["flag"] & f)}
        for (rnd, number), laps in sorted(data["laps"].items()) for n, lap in laps.items()])
    save("driver_race_summary", [
        {"round": r["round"], "driver_id": r["driver_id"], "driver_code": code[r["number"]],
         "team_id": r["team_id"], "grid": r["grid"], "finish": r["finish"],
         "classified": r["classified"], "status": r["status"],
         "positions_gained": r["grid"] - r["finish"] if r["classified"] else None,
         "quali_position": r["quali_position"],
         "quali_gap_pct": r["quali_gap"] and round(r["quali_gap"], 3)
                          if r["quali_gap"] else r["quali_gap"],
         "race_pace_gap_pct": None if r["pace_gap"] is None else round(r["pace_gap"], 3),
         "clean_laps": r["clean_laps"],
         "median_clean_lap_s": r["median_clean"] and round(r["median_clean"], 3)}
        for r in data["table"]])
    save("stints_clean", [
        {"round": r["round"], "driver_id": r["driver_id"], "driver_code": code[r["number"]],
         "stint": i, "compound": s["compound"], "lap_start": s["start"], "lap_end": s["end"],
         "laps": s["end"] - s["start"] + 1, "tyre_age_at_start": s["age"]}
        for r in data["table"] for i, s in enumerate(r["stints"], 1)])
    save("pit_visits", [{"driver_code": code[v["driver_number"]], **v} for v in data["visits"]])
    save("neutral_periods", [
        {"round": rnd, "kind": FLAG_NAMES[kind], "start_utc": start.isoformat(),
         "end_utc": end.isoformat(), "seconds": round((end - start).total_seconds(), 1)}
        for rnd, rows in data["periods"].items() for start, end, kind in rows])
    save("teammates", teammates(data["table"]))


if __name__ == "__main__":
    write_derived(build())
