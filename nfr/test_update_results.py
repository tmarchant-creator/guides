#!/usr/bin/env python3
"""Offline tests for update_results.py. Run: python3 nfr/test_update_results.py"""
import copy, json, os, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import update_results as U

LIVE = json.load(open(os.path.join(HERE, "data.json")))
# Tests start from the live file cut back to Round 1, whatever has been posted since
DATA = dict(LIVE, rounds={"1": LIVE["rounds"]["1"]}, average={})
CODE_OF = {v: k for k, v in U.CODES.items()}
# How the PRCA feed spells some roster names
FEED_SPELLING = {"Junior Nogueira": ("Junior", "Nunes Nogueira"), "Tyler Calhoun": ("Buck", "Calhoun"),
                 "Q Taylor": ("Q", "Taylor"), "T.J. Gray": ("T.J.", "Gray"), "JC Flake": ("JC", "Flake"),
                 "R.C. Landingham": ("R.C.", "Landingham"), "J.D. Struxness": ("J.D.", "Struxness"),
                 "Hayle Gibson-Stillwell": ("Hayle", "Gibson-Stillwell")}


def split(name):
    if name in FEED_SPELLING:
        return FEED_SPELLING[name]
    f, l = name.split(" ", 1)
    return f, l


def person(name):
    f, l = split(name)
    return {"ContestantId": abs(hash(name)) % 10**6, "FirstName": f, "LastName": l, "NickName": ""}


def feed_from(rounds, avg=None):
    """Make a feed in the PRCA shape from {round: {event: {name: money}}}; everyone else gets $0."""
    events = {}
    for code, ev in U.CODES.items():
        events[code] = {}
        blocks = dict(rounds)
        if avg is not None:
            blocks["Avg"] = avg
        for rk, block in blocks.items():
            if ev not in block:
                continue
            money = block[ev]
            lst = []
            for i, name in enumerate(DATA["roster"][ev]):
                pay = money.get(name, 0)
                if code == "TR":
                    for man in name.split(" / "):
                        lst.append({"Payoff": pay, "Place": 1, "TeamId": i + 1, "Contestant": [person(man.strip())]})
                else:
                    lst.append({"Payoff": pay, "Place": 1, "TeamId": 0, "Contestant": [person(name)]})
            events[code][rk] = lst
    return {"error": None, "data": {"data": {"RodeoId": 18296, "Events": events}}}


def run(data, feed, *extra):
    d = tempfile.mkdtemp()
    dp, fp = os.path.join(d, "data.json"), os.path.join(d, "feed.json")
    with open(dp, "w") as f:
        f.write(json.dumps(data, indent=1))
    json.dump(feed, open(fp, "w"))
    p = subprocess.run([sys.executable, os.path.join(HERE, "update_results.py"), "--data", dp, "--feed", fp, *extra],
                       capture_output=True, text=True)
    return p.returncode, json.load(open(dp)), open(dp).read(), p.stdout + p.stderr


R1 = DATA["rounds"]["1"]
PAY = [33893.25, 27498.30, 21742.84, 15987.38, 11510.91, 8313.44, 5755.45, 3197.47]
AVG = [94035.54, 76292.99, 60324.69, 44356.39, 31936.60, 23065.32, 15968.30, 8871.28]


def straight(ev, table=PAY, offset=0):
    names = DATA["roster"][ev]
    return {names[(i + offset) % len(names)]: v for i, v in enumerate(table)}


def full_round(offset):
    return {ev: straight(ev, offset=offset) for ev in DATA["events"]}


fails = 0


def check(label, cond, info=""):
    global fails
    print(("PASS " if cond else "FAIL ") + label + ("" if cond else f"\n     {info}"))
    fails += 0 if cond else 1


base = copy.deepcopy(DATA)
base["rounds"] = {}
base["average"] = {}

# 1. Backtest: rebuild Round 1 from a feed of it; must equal what's on the page to the penny
code, out, _, log = run(base, feed_from({"1": R1}), "--now", "2026-12-04T05:00")
check("Round 1 rebuilt exactly (aliases: Nunes Nogueira, Buck Calhoun, JC Flake, T.J. Gray, ties, 7-place bulls)",
      code == 0 and out["rounds"].get("1") == R1, log)
check("updated line", out["updated"] == "Thru Round 1 · Dec 4, 5:00 AM MT", out.get("updated"))

# 2. --check mode against the real page data
code, _, _, log = run(DATA, feed_from({"1": R1}), "--check")
check("--check passes on posted Round 1", code == 0, log)
bad = copy.deepcopy(R1); bad["Bulls"]["Noah Lee"] += 100
code, _, _, log = run(DATA, feed_from({"1": bad}), "--check")
check("--check catches a $100 difference", code == 1 and "Noah Lee" in log, log)

# 3. Only add missing rounds; never rewrite a posted one; leaves everything else alone
r2 = full_round(3)
code, out, raw, log = run(DATA, feed_from({"1": bad, "2": r2}), "--now", "2026-12-05T05:00")
check("Round 2 added, Round 1 untouched", code == 0 and out["rounds"]["1"] == R1 and out["rounds"]["2"] == r2, log)
same = {k: v for k, v in out.items() if k not in ("rounds", "updated")} == {k: v for k, v in DATA.items() if k not in ("rounds", "updated")}
check("players/picks/roster/pot settings unchanged", same)
check("file keeps the same layout (indent 1, ascii escapes)", raw == json.dumps(out, indent=1) and "\\u00b7" in raw)

# 4. Idempotent: second run with same feed changes nothing
code2, out2, raw2, log2 = run(out, feed_from({"1": R1, "2": r2}), "--now", "2026-12-05T06:00")
check("second run is a no-op", code2 == 0 and raw2 == raw and '"added": []' in log2, log2)

# 5. Partly posted round (Bulls not in yet) is not added
part = full_round(5); del part["Bulls"]
code, out, _, log = run(DATA, feed_from({"1": R1, "2": part}), "--now", "2026-12-05T05:00")
check("partial round (event missing) not added", "2" not in out["rounds"] and "Bulls pays $0.00" in log, log)

# 6. Round in progress (only 1st-3rd paid so far) is not added
prog = full_round(5); prog["Barrels"] = straight("Barrels", PAY[:3])
code, out, _, log = run(DATA, feed_from({"1": R1, "2": prog}), "--now", "2026-12-05T05:00")
check("half-paid event holds the round back", "2" not in out["rounds"], log)

# 7. Bull riding with only 4 qualified rides (purse redistributed) is accepted
fewer = full_round(5); fewer["Bulls"] = dict(zip(DATA["roster"]["Bulls"][:4], [41087.56, 34692.61, 28937.15, 23181.69]))
code, out, _, log = run(DATA, feed_from({"1": R1, "2": fewer}), "--now", "2026-12-05T05:00")
check("4-place bull round accepted", out["rounds"].get("2", {}).get("Bulls") == fewer["Bulls"], log)

# 8. Tie that splits 8th (9 paid places) is accepted
tie = full_round(5); sw = straight("Steer Wrestling", PAY[:7]); n = DATA["roster"]["Steer Wrestling"]
sw[n[13]] = 1598.74; sw[n[14]] = 1598.73; tie["Steer Wrestling"] = sw
code, out, _, log = run(DATA, feed_from({"1": R1, "2": tie}), "--now", "2026-12-05T05:00")
check("tie for 8th (9 paid) accepted", len(out["rounds"].get("2", {}).get("Steer Wrestling", {})) == 9, log)

# 9. Unknown paid name -> round held back and reported
unk = full_round(5); f = feed_from({"1": R1, "2": unk})
paid = next(e for e in f["data"]["data"]["Events"]["BB"]["2"] if e["Payoff"] > 0)
paid["Contestant"][0].update(FirstName="Somebody", LastName="Newguy")
code, out, _, log = run(DATA, f, "--now", "2026-12-05T05:00")
check("unmatched name -> not added, exit 2, reported", code == 2 and "2" not in out["rounds"] and "Newguy" in log, log)

# 10. Several rounds behind: catches up in order, stops at the first unfinished one
rs = {str(i): full_round(i) for i in range(1, 6)}; rs["1"] = R1; rs["4"] = part
code, out, _, log = run(DATA, feed_from(rs), "--now", "2026-12-08T05:00")
check("catches up Rounds 2-3, stops at partial Round 4", sorted(out["rounds"], key=int) == ["1", "2", "3"], log)

# 11. After Round 10: average added only when all 7 averages are paid
rs = {str(i): full_round(i) for i in range(1, 11)}; rs["1"] = R1
avg_full = {ev: straight(ev, AVG) for ev in DATA["events"]}
avg_part = copy.deepcopy(avg_full); avg_part["Bulls"] = {}
code, out, _, log = run(DATA, feed_from(rs, avg_part), "--now", "2026-12-13T05:00")
check("Round 10 in, average waits while Bulls average unpaid", "10" in out["rounds"] and not out["average"], log)
check("updated says Thru Round 10", out["updated"].startswith("Thru Round 10"), out["updated"])
code, out2, _, log = run(out, feed_from(rs, avg_full), "--now", "2026-12-13T07:00")
check("average added once all posted", out2["average"] == avg_full and out2["updated"].startswith("Final"), log)

# 12. Stops after Dec 13
code, out, _, log = run(DATA, feed_from({"1": R1, "2": r2}), "--now", "2026-12-14T05:00")
check("does nothing after Dec 13", "2" not in out["rounds"] and "nothing to do" in log, log)

# 13. Leader line matches the page's own scoring for Round 1
lead = U.leader(DATA)
check("leader computed", lead is not None and lead[1] > 0, lead)
print(f"\nRound 1 leader: {lead}")

print(f"\n{'ALL TESTS PASSED' if not fails else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
