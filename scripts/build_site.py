"""Build docs/index.html: one self-contained file with Plotly, the data, the styles and the code.

Usage:  python scripts/build_site.py
"""
import html
import json
import re
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from findings import findings
from process import ROOT, build, group, load, teammates, write_derived

SRC, OUT = ROOT / "src", ROOT / "docs" / "index.html"


def rounded(value, digits=4):
    return None if value is None else round(value, digits)


def endpoints(log):
    """Summarise the download log: one entry per API endpoint."""
    groups = defaultdict(lambda: {"requests": 0, "rows": 0, "fetched": ""})
    for row in log:
        url = re.sub(r"[?&](offset|limit)=\d+", "", row["url"])
        url = re.sub(r"session_key=\d+", "session_key={key}", url)
        url = re.sub(r"/\d+/(driver|constructor)Standings", r"/{round}/\1Standings", url)
        name = re.search(r"/(\w+)(\.json)?(\?|$)", url).group(1)
        group = groups[name]
        group["url"] = url
        # Paged requests repeat the same total, so rows are only added up for per-race requests.
        group["rows"] = group["rows"] + int(row["rows"]) if "{" in url else int(row["rows"])
        group["requests"] += 1
        group["fetched"] = max(group["fetched"], row["fetched_at_utc"])
    return groups


def payload(data):
    """Everything the browser needs, as plain JSON."""
    rounds = range(1, len(data["races"]) + 1)
    ids = {d["number"]: key for key, d in data["drivers"].items()}

    def progression(rows, key):
        points, rank = defaultdict(lambda: [None] * len(rounds)), {}
        for r in rows:
            points[r[key]][int(r["round"]) - 1] = float(r["points"])
            if int(r["round"]) == len(rounds):
                rank[r[key]] = int(r["position"] or 99)
        order = sorted(points, key=lambda k: (-(points[k][-1] or 0), rank.get(k, 99)))
        return points, order

    driver_points, driver_order = progression(data["driver_standings"], "driver_id")
    team_points, team_order = progression(data["team_standings"], "constructor_id")
    race_laps = defaultdict(int)
    for r in data["table"]:
        race_laps[r["round"]] = max(race_laps[r["round"]], r["laps"])

    laps = defaultdict(dict)                               # laps[round][driver] = {t: ms, f: flags}
    for (rnd, number), own in data["laps"].items():
        last = max(own, default=0)
        laps[rnd][ids[number]] = {
            "t": [own[n]["time"] and round(own[n]["time"] * 1000) if n in own else None
                  for n in range(1, last + 1)],
            "f": [own[n]["flag"] if n in own else 0 for n in range(1, last + 1)]}

    log = data["fetch_log"]
    return {
        "season": int(data["races"][0]["date"][:4]),
        "through": data["races"][-1]["date"],
        "fetched": max(r["fetched_at_utc"] for r in log),
        "races": [{"round": int(r["round"]), "name": r["race_name"], "short": r["short"],
                   "date": r["date"], "sprint": r["is_sprint_weekend"] == "TRUE",
                   "laps": race_laps[int(r["round"])]} for r in data["races"]],
        "teams": data["teams"], "teamOrder": team_order, "teamPoints": team_points,
        "drivers": {key: {"code": d["code"], "name": d["name"], "last": d["last"],
                          "team": max(d["teams"], key=d["teams"].get)}
                    for key, d in data["drivers"].items()},
        "driverOrder": driver_order, "points": driver_points,
        "table": [{"round": r["round"], "driver": r["driver_id"], "team": r["team_id"],
                   "grid": r["grid"], "finish": r["finish"], "classified": r["classified"],
                   "status": r["status"], "points": r["points"], "laps": r["laps"],
                   "quali": rounded(r["quali_gap"]), "pace": rounded(r["pace_gap"]),
                   "stints": [[s["compound"], s["start"], s["end"], s["age"]] for s in r["stints"]]}
                  for r in data["table"]],
        "laps": laps, "teammates": teammates(data["table"]), "findings": findings(data),
        "endpoints": endpoints(log)}


def gap_notes(data):
    """The data-gap list at the bottom of the page (Chinese), with counts taken from the data."""
    name = {d["number"]: d["last"] for d in data["drivers"].values()}
    missing, no_quali = defaultdict(list), defaultdict(list)
    for r in data["table"]:
        own = data["laps"].get((r["round"], r["number"]), {})
        for n in range(1, r["laps"] + 1):
            if not own.get(n, {}).get("time"):
                missing[r["round"], n].append(name[r["number"]])
        if r["quali_gap"] is None:
            no_quali[r["round"]].append(name[r["number"]])
    # Count the cars whose rebuilt stints differ from the OpenF1 rows, up to their last full lap.
    spans = lambda rows, last: [(c, int(a), min(int(b), last)) for c, a, b in rows if int(a) <= last]
    raw, starters = group(load("stints"), "round", "driver_number"), [r for r in data["table"] if r["stints"]]
    corrected = sum(
        spans([(s["compound"], s["lap_start"], s["lap_end"]) for s in raw[r["round"], r["number"]]], r["laps"])
        != spans([(s["compound"], s["start"], s["end"]) for s in r["stints"]], r["laps"]) for r in starters)
    visits = data["visits"]
    unknown = [f"第 {r['round']} 站 {name[r['number']]}" for r in data["table"]
               if any(s["compound"] == "UNKNOWN" for s in r["stints"])]
    return [
        f"{sum(map(len, missing.values()))} 个正赛圈没有圈速："
        + "；".join(f"第 {rnd} 站第 {n} 圈的 {'、'.join(who)}" for (rnd, n), who in sorted(missing.items()))
        + "。图中留空，没有补值。",
        f"{sum(map(len, no_quali.values()))} 人次没有排位成绩："
        + "；".join(f"第 {rnd} 站 {'、'.join(who)}" for rnd, who in sorted(no_quali.items())) + "。",
        "OpenF1 的轮胎段有三类错误：第 1、5、6 站比实际早一圈结束；第 16 站几乎所有车的换胎圈号都不对；"
        "第 6、15、19 站常把同一套胎记成两段。页面按出站圈重建了起止圈，"
        f"{len(starters)} 份记录中有 {corrected} 份与原始数据不同。另按 McLaren 的赛后说明，"
        "剔除了第 16 站 Piastri 的一条多余记录。" + "、".join(unknown) + " 有一段胎种未知。",
        f"{len(visits)} 次进站中有 {sum(v['stop_s'] is None for v in visits)} 次缺少静止时间，"
        "所以页面不做停站时长排名。第 1 站有 9 条进站记录的圈号有误，已按出站时间改正。",
        "Jolpica 不标注维修区发车，这些车手按队尾的发车位显示。",
        "冲刺赛只计入积分，没有下载冲刺赛的圈速和轮胎数据。",
        "赛历中的 Sakhir 与 Jeddah 两站取消，全年共 23 站。第 16 站 Bahrain Grand Prix 改在 Sepang 举行。",
        "第 12–14 站 Lawson 代表 Red Bull、Tsunoda 代表 Racing Bulls。Haas 的 Ocon 在第 19 站由 Hirakawa 代替，"
        "第 20–23 站由 Camara 代替。同队对比按每站实际阵容计算。"]


def main():
    data = build()
    write_derived(data)
    site = payload(data)
    fetched = datetime.fromisoformat(site["fetched"]).astimezone(timezone(timedelta(hours=8)))
    read = lambda name: (SRC / name).read_text(encoding="utf-8")
    locale = read("vendor/zh-cn.js").replace("module.exports =", "Plotly.register(").rstrip().rstrip(";") + ");"
    parts = {
        "season": str(site["season"]), "through": site["through"],
        "last_race": f"第 {len(site['races'])} 站 {site['races'][-1]['short']}",
        "fetched": fetched.strftime("%Y-%m-%d %H:%M"),
        "gaps": "\n".join(f"<li>{html.escape(note)}</li>" for note in gap_notes(data)),
        "css": read("style.css"),
        # "</" would end the script element early, so it is escaped inside the JSON.
        "data": json.dumps(site, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/"),
        "plotly": read("vendor/plotly-cartesian.min.js").replace("</script", "<\\/script"),
        "locale": locale, "charts": read("charts.js"), "app": read("app.js")}
    page = re.sub(r"\{\{(\w+)\}\}", lambda m: parts[m.group(1)], read("template.html"))
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(page, encoding="utf-8")
    print(f"{OUT.relative_to(ROOT)}: {len(page.encode()) / 1e6:.2f} MB, data {len(parts['data']) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
