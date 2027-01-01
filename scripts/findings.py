"""Write the Chinese "key findings". Every number in the text is computed from the data.

Usage:  python scripts/findings.py      (prints the findings)
"""
from collections import Counter, defaultdict
from statistics import correlation, mean, median

from process import PIT_IN, RED, SC, VSC, build, teammates


def ranks(values):
    """Average ranks, so Spearman's correlation is the Pearson correlation of the ranks."""
    ordered = sorted(values)
    return [mean(i for i, v in enumerate(ordered) if v == value) for value in values]


def same_lap_gap(laps, rnd, a, b):
    """Median of (A - B) lap time over laps that are clean for both drivers, in seconds."""
    first, second = laps[rnd, a], laps[rnd, b]
    gaps = [first[n]["time"] - second[n]["time"] for n in first if n in second
            and first[n]["time"] and second[n]["time"]
            and not first[n]["flag"] and not second[n]["flag"]]
    return median(gaps) if len(gaps) >= 10 else None


def findings(data):
    table, drivers, laps = data["table"], data["drivers"], data["laps"]
    last_round = len(data["races"])
    circuit = {int(r["round"]): r["short"] for r in data["races"]}
    name = {key: d["last"] for key, d in drivers.items()}
    number = {key: d["number"] for key, d in drivers.items()}
    points, team_points, wins = defaultdict(dict), defaultdict(dict), {}
    for r in data["driver_standings"]:
        points[r["driver_id"]][int(r["round"])] = float(r["points"])
        wins[r["driver_id"]] = int(r["wins"])
    for r in data["team_standings"]:
        team_points[r["constructor_id"]][int(r["round"])] = float(r["points"])
    out = []

    def add(title, text, tile, **view):
        """view: which filters the link under the finding applies to the page."""
        out.append({"title": title, "text": text, "tile": tile, "view": view})

    # 1. Champion: when the lead was taken and when it became unbeatable
    def standing(rnd):
        return sorted(points, key=lambda d: -points[d].get(rnd, 0))
    champion, runner_up = standing(last_round)[:2]
    led_from = max(n for n in range(1, last_round + 1) if standing(n)[0] != champion) + 1
    lead = {n: points[champion][n] - max(p.get(n, 0) for d, p in points.items() if d != champion)
            for n in range(1, last_round + 1)}
    sprints = {int(r["round"]) for r in data["races"] if r["is_sprint_weekend"] == "TRUE"}
    still_open = {n: 25 * (last_round - n) + 8 * sum(s > n for s in sprints) for n in lead}
    clinched = min(n for n in lead if lead[n] > still_open[n])
    add(f"{name[champion]} 提前 {last_round - clinched} 站夺冠，从 {circuit[led_from]} 一路领先到收官",
        f"他全年 {points[champion][last_round]:.0f} 分、{wins[champion]} 胜，第 {led_from} 站后升到榜首，"
        f"再没有让出。第 {clinched} 站 {circuit[clinched]} 结束时领先 {lead[clinched]:.0f} 分，"
        f"而剩下 {last_round - clinched} 站最多只能再拿 {still_open[clinched]} 分。", "points")

    # 2. Runner-up in the last eight rounds
    split = last_round - 8
    late = {d: p.get(last_round, 0) - p.get(split, 0) for d, p in points.items()}
    best = max(late, key=late.get)
    late_wins = sum(r["finish"] == 1 and r["driver_id"] == best and r["round"] > split for r in table)
    add(f"最后 8 站得分最多的是 {name[best]}，而不是冠军 {name[champion]}",
        f"从第 {split + 1} 站 {circuit[split + 1]} 起，他拿到 {late[best]:.0f} 分并赢下 {late_wins} 站，"
        f"同期 {name[champion]} 为 {late[champion]:.0f} 分。但前 {split} 站他只有 "
        f"{points[best][split]:.0f} 分，{name[champion]} 有 {points[champion][split]:.0f} 分，最终仍相差 "
        f"{points[champion][last_round] - points[best][last_round]:.0f} 分。",
        "points", drivers=[champion, best])

    # 3. Third place in the constructors' championship
    third, fourth = sorted(team_points, key=lambda t: -team_points[t][last_round])[2:4]
    gap = {n: team_points[third][n] - team_points[fourth][n] for n in range(1, last_round + 1)}
    low = min(gap, key=gap.get)
    team = {key: t["name"] for key, t in data["teams"].items()}
    add(f"{team[third]} 以 {gap[last_round]:.0f} 分优势拿下车队第三",
        f"{team[third]} {team_points[third][last_round]:.0f} 分，{team[fourth]} "
        f"{team_points[fourth][last_round]:.0f} 分。第 {low} 站 {circuit[low]} 后 {team[third]} 还落后 "
        f"{-gap[low]:.0f} 分，之后 {last_round - low} 站比对手多拿 {gap[last_round] - gap[low]:.0f} 分。",
        "teams")

    # 4. How often the front row wins
    winners = [r for r in table if r["finish"] == 1]
    front = [r for r in winners if r["grid"] <= 2]
    others = sorted((r for r in winners if r["grid"] > 2), key=lambda r: -r["grid"])
    add(f"{last_round} 场正赛有 {len(front)} 场由头排发车的车手获胜",
        f"其中 {sum(r['grid'] == 1 for r in winners)} 场从第 1 位发车。例外只有 {len(others)} 场："
        + "、".join(f"{circuit[r['round']]} 的 {name[r['driver_id']]}（第 {r['grid']} 位）" for r in others)
        + "。", "grid", grid_view="matrix")

    # 5. Order changes versus safety cars
    shuffle = {}
    for rnd in circuit:
        rows = [r for r in table if r["round"] == rnd and r["classified"]]
        grid, finish = [r["grid"] for r in rows], [r["finish"] for r in rows]
        shuffle[rnd] = (correlation(ranks(grid), ranks(finish)),
                        mean(abs(g - f) for g, f in zip(grid, finish)))
    wild, calm = min(shuffle, key=lambda n: shuffle[n][0]), max(shuffle, key=lambda n: shuffle[n][0])
    assert [n for n in circuit if not data["periods"][n]] == [wild]      # the only uninterrupted race
    stint_laps = Counter()
    for r in table:
        for s in r["stints"] if r["round"] == wild else []:
            stint_laps[s["compound"]] += s["end"] - s["start"] + 1
    climb = max((r for r in table if r["classified"]), key=lambda r: r["grid"] - r["finish"])
    assert climb["round"] == wild
    add(f"{circuit[wild]} 全场没有安全车，名次变动却是全年最大",
        f"发车位与完赛名次的秩相关系数只有 {shuffle[wild][0]:.2f}，平均每人变动 {shuffle[wild][1]:.1f} 位。"
        f"这一站 {stint_laps['INTERMEDIATE'] / sum(stint_laps.values()):.0%} 的圈数用半雨胎完成，"
        f"{name[climb['driver_id']]} 从第 {climb['grid']} 位追到第 {climb['finish']} 位，是全年单场最大涨幅。"
        f"最稳定的是 {circuit[calm]}，相关系数 {shuffle[calm][0]:.2f}。", "grid", race=wild)

    # 6. Reliability: entries without a classified finish
    entries, lost = Counter(r["team_id"] for r in table), Counter(
        r["team_id"] for r in table if not r["classified"])
    order = lost.most_common()
    worst, second, least = order[0][0], order[1][0], min(entries, key=lambda t: lost[t])
    add(f"{team[worst]} 有 {lost[worst]} 次参赛没有取得完赛名次，占 {lost[worst] / entries[worst]:.0%}",
        f"每队两台车全年共 {entries[worst]} 次参赛。{team[second]} 有 {lost[second]} 次未完赛，"
        f"{team[least]} 只有 {lost[least]} 次。全部车队合计 {sum(lost.values())} 次，"
        f"{team[worst]} 与 {team[second]} 占了 {(lost[worst] + lost[second]) / sum(lost.values()):.0%}。",
        "grid", drivers=sorted({r["driver_id"] for r in table if r["team_id"] in (worst, second)}))

    # 7. Qualifying pace versus race pace
    full = {d: [r for r in table if r["driver_id"] == d] for d in drivers}
    full = {d: rows for d, rows in full.items() if len(rows) >= 5}
    quali = {d: median(r["quali_gap"] for r in rows if r["quali_gap"] is not None)
             for d, rows in full.items()}
    race = {d: median(r["pace_gap"] for r in rows if r["pace_gap"] is not None)
            for d, rows in full.items()}
    fast, next_fast = sorted(race, key=race.get)[:2]
    assert fast == min(quali, key=quali.get)
    top = [d for d in points if points[d][last_round] >= 200]            # front-running drivers
    fade = max(top, key=lambda d: race[d] - quali[d])
    add(f"{name[fast]} 排位和正赛都最快，{name[fade]} 到正赛掉速最多",
        f"以每站最快车手为 0%，{name[fast]} 的全季中位差距是排位 {quali[fast]:.2f}%、正赛 {race[fast]:.2f}%。"
        f"{name[fade]} 从排位的 {quali[fade]:.2f}% 扩大到正赛的 {race[fade]:.2f}%，"
        f"在年度 200 分以上的车手里掉得最多，正赛速度排到 {name[next_fast]}（{race[next_fast]:.2f}%）之后。",
        "pace", drivers=top)

    # 8. Team-mates: closest and most one-sided pairs
    pairs = [p for p in teammates(table) if p["races"] >= 18]
    close = min(pairs, key=lambda p: abs(p["quali_gap_pct"]) + abs(p["pace_gap_pct"]))
    wide = max(pairs, key=lambda p: abs(p["quali_a"] - p["quali_b"]))
    sunday = max(pairs, key=lambda p: abs(p["race_a"] - p["race_b"]))

    def duel(pair, kind):
        """('Alonso', 'Stroll', 19, 2) with the winner first."""
        a, b = (name[pair["driver_a"]], pair[kind + "_a"]), (name[pair["driver_b"]], pair[kind + "_b"])
        (w, x), (l, y) = (a, b) if a[1] >= b[1] else (b, a)
        return w, l, x, y
    cq, cr, wq, sr = duel(close, "quali"), duel(close, "race"), duel(wide, "quali"), duel(sunday, "race")
    add(f"{team[close['team_id']]} 两位车手最接近，{wq[0]} 对 {wq[1]} 的排位最悬殊",
        f"{cq[0]} 排位以 {cq[2]}–{cq[3]} 领先 {cq[1]}，{cr[0]} 则在正赛以 {cr[2]}–{cr[3]} 占优，"
        f"两人正赛速度的中位差只有 {abs(close['pace_gap_pct']):.2f}%。{wq[0]} 排位 {wq[2]}–{wq[3]} 胜 {wq[1]}。"
        f"正赛最悬殊的是 {sr[0]}，两人都完赛的场次里 {sr[2]}–{sr[3]} 胜 {sr[1]}。", "mates")

    # 9. Pit stops under neutralised conditions
    all_laps = [lap for own in laps.values() for lap in own.values()]
    slow = sum(bool(lap["flag"] & (SC | VSC)) for lap in all_laps) / len(all_laps)
    visits = [v for v in data["visits"] if v["under"] != "red_flag"]
    cheap = [v for v in visits if v["under"] != "green"]
    one_stop = [r for r in winners if len(r["stints"]) == 2]
    usual = Counter(tuple(s["compound"] for s in r["stints"]) for r in one_stop).most_common(1)[0]
    words = {"SOFT": "软胎", "MEDIUM": "中性胎", "HARD": "硬胎"}
    busiest = Counter(v["round"] for v in cheap).most_common(1)[0][0]
    add(f"安全车和虚拟安全车只占 {slow:.0%} 的圈数，却承接了 {len(cheap) / len(visits):.0%} 的进站",
        f"除红旗期间外共有 {len(visits)} 次进站，其中 {len(cheap)} 次发生在安全车或虚拟安全车期间，"
        f"{circuit[busiest]} 最集中。{last_round} 位分站冠军里有 {len(one_stop)} 位只换过一次胎，"
        f"其中 {usual[1]} 位是{words[usual[0][0]]}换{words[usual[0][1]]}。", "tyres", race=busiest)

    # 10. Runner-up against champion on the same laps
    gaps = {n: same_lap_gap(laps, n, number[best], number[champion]) for n in circuit}
    gaps = {n: g for n, g in gaps.items() if g is not None}
    runs, run = [], []
    for n in sorted(gaps):                                 # longest run of races where `best` was faster
        run = run + [n] if gaps[n] < 0 else []
        runs.append(run)
    streak = max(runs, key=len)
    before = [n for n in gaps if n < streak[0]]
    quicker = [n for n in before if gaps[n] < 0]
    peak = min(streak, key=gaps.get)
    add(f"从 {circuit[streak[0]]} 起，{name[best]} 连续 {len(streak)} 站的圈速快过 {name[champion]}",
        f"只比较两人同一圈都没有进站、也没有安全车的圈速。此前可比的 {len(before)} 站里，{name[best]} "
        f"只在 {'、'.join(circuit[n] for n in quicker)} 略快；第 {streak[0]} 站到第 {streak[-1]} 站他每站都更快，"
        f"{circuit[peak]} 的中位优势达到每圈 {-gaps[peak]:.2f} 秒。",
        "trace", race=peak, a=best, b=champion)
    return out


if __name__ == "__main__":
    for i, item in enumerate(findings(build()), 1):
        print(f"{i}. {item['title']}\n   {item['text']}\n   -> {item['tile']} {item['view']}")
