"""Download one F1 season from Jolpica-F1 and OpenF1 and save it as CSV files.

Usage:  python scripts/fetch_data.py [season]      (default season: 2026)

Every API response is cached in data/cache/, so a second run makes no requests.
Only the Python standard library is needed.
"""
import csv
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

SEASON = int(sys.argv[1]) if len(sys.argv) > 1 else 2026
ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "data" / "cache" / str(SEASON)
RAW = ROOT / "data" / "raw"
JOLPICA = "https://api.jolpi.ca/ergast/f1"
OPENF1 = "https://api.openf1.org/v1"


class Throttle:
    """Sliding window limiter: at most per_sec calls in 1 s and per_min calls in 60 s."""

    def __init__(self, per_sec, per_min):
        self.per_sec, self.per_min = per_sec, per_min
        self.calls = deque()

    def wait(self):
        while True:
            now = time.monotonic()
            while self.calls and now - self.calls[0] >= 60:
                self.calls.popleft()                       # forget calls older than a minute
            last_second = [t for t in self.calls if now - t < 1]
            if len(self.calls) < self.per_min and len(last_second) < self.per_sec:
                self.calls.append(now)
                return
            time.sleep(0.1)


# OpenF1 free tier: 3 req/s and 30 req/min. Jolpica: 4 req/s and 500 req/hour.
# Stay below all of these limits.
LIMITS = {JOLPICA: Throttle(1, 40), OPENF1: Throttle(2, 28)}
LOG = []                                                   # one row per API response


def log_response(url, cached, data):
    """Record when a response was downloaded (the cache file's modification time)."""
    fetched = datetime.fromtimestamp(cached.stat().st_mtime, timezone.utc)
    rows = len(data) if isinstance(data, list) else int(data["MRData"]["total"])
    LOG.append({"url": url, "fetched_at_utc": fetched.strftime("%Y-%m-%dT%H:%M:%SZ"), "rows": rows})


def get_json(base, path, **params):
    """GET base/path as JSON, from the local cache when possible."""
    query = urllib.parse.urlencode(params)
    name = f"{path}?{query}".replace("/", "_").replace("?", "__").replace("&", "_")
    cached = CACHE / base.split("//")[1].split(".")[1] / f"{name}.json"
    url = f"{base}/{path}?{query}"
    if cached.exists():
        data = json.loads(cached.read_text(encoding="utf-8"))
        log_response(url, cached, data)
        return data

    for attempt in range(6):
        LIMITS[base].wait()
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "f1-season-dashboard"})
            with urllib.request.urlopen(request, timeout=60) as response:
                data = json.load(response)
            break
        except urllib.error.HTTPError as error:
            if error.code == 404:                          # OpenF1 answers 404 for "no rows"
                data = []
                break
            wait = 15 * (attempt + 1) if error.code == 429 else 3 * (attempt + 1)
            print(f"  HTTP {error.code} on {url}, retrying in {wait}s")
            time.sleep(wait)
        except (urllib.error.URLError, TimeoutError) as error:
            print(f"  {error} on {url}, retrying")
            time.sleep(3 * (attempt + 1))
    else:
        raise RuntimeError(f"Giving up on {url}")

    cached.parent.mkdir(parents=True, exist_ok=True)
    cached.write_text(json.dumps(data), encoding="utf-8")
    log_response(url, cached, data)
    return data


def jolpica_races(path):
    """Return the Races list of a Jolpica endpoint, following its 100-row pages."""
    races, offset = {}, 0
    while True:
        page = get_json(JOLPICA, f"{SEASON}/{path}.json", limit=100, offset=offset)["MRData"]
        for race in page["RaceTable"]["Races"]:
            if race["round"] not in races:
                races[race["round"]] = race
            else:                                          # a race can be split over two pages
                for key, value in race.items():
                    if isinstance(value, list):
                        races[race["round"]].setdefault(key, []).extend(value)
        offset += 100
        if offset >= int(page["total"]):
            return sorted(races.values(), key=lambda r: int(r["round"]))


def save_csv(name, rows):
    """Write a list of flat dicts; columns keep their first-seen order."""
    columns = list(dict.fromkeys(key for row in rows for key in row))
    with open(RAW / f"{name}.csv", "w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=columns, lineterminator="\n")
        writer.writeheader()
        for row in rows:                                   # TRUE/FALSE loads as a logical in R and pandas
            writer.writerow({k: str(v).upper() if isinstance(v, bool) else v for k, v in row.items()})
    print(f"{name}.csv: {len(rows)} rows")


def person(entry):
    """Driver and team columns shared by the results, sprint and qualifying tables."""
    driver, team = entry["Driver"], entry["Constructor"]
    return {
        "driver_id": driver["driverId"], "driver_code": driver.get("code"),
        "driver_number": entry.get("number"),
        "driver_name": f'{driver["givenName"]} {driver["familyName"]}',
        "constructor_id": team["constructorId"], "constructor_name": team["name"],
    }


def result_rows(races, key):
    rows = []
    for race in races:
        for entry in race.get(key, []):
            fastest = entry.get("FastestLap", {})
            rows.append({
                "round": race["round"], "race_name": race["raceName"], **person(entry),
                "grid": entry["grid"], "position": entry["position"],
                "position_text": entry["positionText"], "points": entry["points"],
                "laps": entry["laps"], "status": entry["status"],
                "race_time_ms": entry.get("Time", {}).get("millis"),
                "gap_text": entry.get("Time", {}).get("time"),
                "fastest_lap": fastest.get("lap"),
                "fastest_lap_time": fastest.get("Time", {}).get("time"),
                "fastest_lap_rank": fastest.get("rank"),
            })
    return rows


def fetch_jolpica():
    schedule = jolpica_races("races")
    save_csv("results", result_rows(jolpica_races("results"), "Results"))
    save_csv("sprint_results", result_rows(jolpica_races("sprint"), "SprintResults"))
    save_csv("qualifying", [
        {"round": race["round"], "race_name": race["raceName"], **person(entry),
         "position": entry["position"],
         "q1": entry.get("Q1"), "q2": entry.get("Q2"), "q3": entry.get("Q3")}
        for race in jolpica_races("qualifying") for entry in race["QualifyingResults"]])

    drivers, teams = [], []
    for race in schedule:                                  # official standings after every round
        rnd = race["round"]
        table = get_json(JOLPICA, f"{SEASON}/{rnd}/driverStandings.json", limit=100)
        for lists in table["MRData"]["StandingsTable"]["StandingsLists"]:
            for s in lists["DriverStandings"]:
                drivers.append({
                    "round": rnd, "position": s.get("position"), "driver_id": s["Driver"]["driverId"],
                    "driver_code": s["Driver"].get("code"), "points": s["points"], "wins": s["wins"],
                    "constructor_ids": "|".join(c["constructorId"] for c in s["Constructors"])})
        table = get_json(JOLPICA, f"{SEASON}/{rnd}/constructorStandings.json", limit=100)
        for lists in table["MRData"]["StandingsTable"]["StandingsLists"]:
            for s in lists["ConstructorStandings"]:
                teams.append({
                    "round": rnd, "position": s.get("position"),
                    "constructor_id": s["Constructor"]["constructorId"],
                    "constructor_name": s["Constructor"]["name"],
                    "points": s["points"], "wins": s["wins"]})
    save_csv("driver_standings", drivers)
    save_csv("constructor_standings", teams)
    return schedule


def fetch_openf1(schedule):
    sessions = get_json(OPENF1, "sessions", year=SEASON)
    grand_prix = {s["date_start"][:10]: s for s in sessions
                  if s["session_name"] == "Race" and not s["is_cancelled"]}
    races, tables = [], {name: [] for name in
                         ("drivers", "laps", "stints", "pit", "race_control", "session_result")}
    for race in schedule:
        # Both APIs use UTC dates, so the race date links a Jolpica round to an OpenF1 session.
        session = grand_prix.get(race["date"])
        place = race["Circuit"]["Location"]
        races.append({
            "round": race["round"], "race_name": race["raceName"],
            "circuit_id": race["Circuit"]["circuitId"],
            "circuit_name": race["Circuit"]["circuitName"],
            "locality": place["locality"], "country": place["country"],
            "date": race["date"], "time_utc": race.get("time"), "is_sprint_weekend": "Sprint" in race,
            "meeting_key": session and session["meeting_key"],
            "session_key": session and session["session_key"],
            "circuit_short_name": session and session["circuit_short_name"]})
        if not session:
            print(f"  no OpenF1 race session found for round {race['round']}")
            continue
        for name in tables:
            rows = get_json(OPENF1, name, session_key=session["session_key"])
            for row in rows:
                # Mini-sector status codes are arrays, which do not fit a flat CSV.
                flat = {k: v for k, v in row.items()
                        if not isinstance(v, (list, dict)) and not k.startswith("segments_")}
                tables[name].append({"round": race["round"], **flat})
        print(f"  round {race['round']} {race['raceName']}: OpenF1 done")
    save_csv("races", races)
    file_names = {"pit": "pit_stops", "drivers": "session_drivers"}
    for name, rows in tables.items():
        save_csv(file_names.get(name, name), rows)


if __name__ == "__main__":
    RAW.mkdir(parents=True, exist_ok=True)
    fetch_openf1(fetch_jolpica())
    save_csv("fetch_log", LOG)
