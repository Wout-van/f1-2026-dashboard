"""Cross-check the two sources and list every data gap.

Usage:  python scripts/check_data.py      (exit code 1 if a check fails)
"""
import sys
from collections import Counter, defaultdict

from process import build, load


def main():
    data, failed = build(), []
    results, laps = load("results"), load("laps")
    code = {int(r["driver_number"]): r["driver_code"] for r in results}

    def check(name, problems):
        print(f"[{'ok' if not problems else 'FAIL'}] {name}", *problems[:10], sep="\n     " if problems else "")
        if problems:
            failed.append(name)

    # 1. Race points + sprint points must equal the official standings after every round.
    for label, rows, key, table in (
            ("drivers", results + load("sprint_results"), "driver_id", load("driver_standings")),
            ("teams", results + load("sprint_results"), "constructor_id", load("constructor_standings"))):
        total, wrong = defaultdict(float), []
        for rnd in range(1, len(data["races"]) + 1):
            for r in rows:
                if int(r["round"]) == rnd:
                    total[r[key]] += float(r["points"])
            wrong += [f"round {rnd} {r[key]}: {total[r[key]]} != {r['points']}" for r in table
                      if int(r["round"]) == rnd and total[r[key]] != float(r["points"])]
        check(f"points add up to the official standings ({label})", wrong)

    # 2. Both APIs must agree on the finishing order.
    openf1 = {(r["round"], r["driver_number"]): r["position"] for r in load("session_result")}
    check("Jolpica and OpenF1 agree on classified positions", [
        f"round {r['round']} {r['driver_code']}: {r['position']} != {openf1.get((r['round'], r['driver_number']))}"
        for r in results if r["position_text"].isdigit()
        and openf1.get((r["round"], r["driver_number"])) != r["position"]])

    # 3. Every starter's stints must cover lap 1 to the last lap without holes.
    check("stints cover every race lap", [
        f"round {r['round']} {code[r['number']]}: {r['stints']}" for r in data["table"]
        if r["started"] and r["laps"] and not (
            r["stints"] and r["stints"][0]["start"] == 1 and r["stints"][-1]["end"] >= r["laps"]
            and all(a["end"] + 1 == b["start"] for a, b in zip(r["stints"], r["stints"][1:])))])

    # Known gaps: reported, not treated as errors.
    print("\nData gaps")
    missing = defaultdict(list)
    for r in data["table"]:
        have = {n for n, lap in data["laps"].get((r["round"], r["number"]), {}).items() if lap["time"]}
        for n in range(2, r["laps"] + 1):                  # lap 1 has no time in OpenF1 for some cars
            if n not in have:
                missing[r["round"], n].append(code[r["number"]])
    for (rnd, n), who in sorted(missing.items()):
        print(f"  lap time missing: round {rnd} lap {n}: {', '.join(sorted(who))}")
    for r in data["table"]:
        if r["quali_gap"] is None:
            print(f"  no qualifying time: round {r['round']} {code[r['number']]}")
    visits = data["visits"]
    print(f"  pit visits without a stationary time: {sum(v['stop_s'] is None for v in visits)} of {len(visits)}")
    print("  stints by compound:", dict(Counter(s["compound"] for r in data["table"] for s in r["stints"])))

    # How many pit rows had a lap number that does not match the out-lap flag?
    stops = {(v["round"], v["driver_number"], v["lap"]) for v in visits}
    rows = {(int(p["round"]), int(p["driver_number"]), int(p["lap_number"])) for p in load("pit_stops")}
    print(f"  pit_stops.csv rows with a wrong lap number, per round:",
          dict(sorted(Counter(r for r, _, _ in rows - stops).items())))
    return bool(failed)


if __name__ == "__main__":
    sys.exit(main())
