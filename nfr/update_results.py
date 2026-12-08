#!/usr/bin/env python3
"""Auto-update nfr/data.json from the official PRCA results feed.

Runs on GitHub Actions (see .github/workflows/nfr-results.yml). Standard
library only. Reads the same JSON feed prorodeo.com's NFR results page uses,
adds every finished go-round (and the average after Round 10) that isn't in
data.json yet, and writes the file back. It never touches players, picks,
photos or pot settings, and never rewrites a round that's already posted.

Usage:
  python3 nfr/update_results.py                 # fetch live feed, update data.json
  python3 nfr/update_results.py --feed FILE     # use a saved feed instead
  python3 nfr/update_results.py --check         # backtest: rebuild posted rounds, compare, change nothing
  python3 nfr/update_results.py --now 2026-12-14T05:00   # pretend it's this MT time
"""
import argparse, datetime as dt, json, os, re, sys, unicodedata, urllib.request

FEED = "https://d1kfpvgfupbmyo.cloudfront.net/services/nfr.ashx/results?id=18296"
CODES = {"BB": "Bareback", "SW": "Steer Wrestling", "TR": "Team Roping",
         "SB": "Saddle Bronc", "TD": "Tie-Down", "GB": "Barrels", "BR": "Bulls"}
ROUND_PURSE = 127899.04   # 1st-8th go-round payouts added up (per man in team roping)
AVG_PURSE = 354851.11     # 1st-8th average payouts added up
LAST_DAY = dt.date(2026, 12, 13)
# Names the feed spells differently from the roster: feed name -> roster name
ALIASES = {"buck calhoun": "Tyler Calhoun", "tyler buck calhoun": "Tyler Calhoun",
           "junior nunes nogueira": "Junior Nogueira", "stetson dell wright": "Stetson Wright",
           "kassie mowry-owens": "Kassie Mowry"}


class FeedError(Exception):
    pass


def mt_now():
    # Mountain Time without needing tz data: MST (UTC-7) all of December.
    return dt.datetime.now(dt.timezone.utc).replace(tzinfo=None) - dt.timedelta(hours=7)


def norm(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()
    s = re.sub(r"['\".]", "", s.lower())
    return re.sub(r"\s+", " ", s.replace("-", " ")).strip()


def match_name(first, last, roster_names):
    """Return the roster spelling for a contestant, or None."""
    full = norm(f"{first} {last}")
    if full in ALIASES and ALIASES[full] in roster_names:
        return ALIASES[full]
    by_norm = {norm(n): n for n in roster_names}
    if full in by_norm:
        return by_norm[full]
    # Same last word of the surname and unique in this event (Nunes Nogueira -> Nogueira)
    last_tok = norm(last).split(" ")[-1] if norm(last) else ""
    cands = [n for n in roster_names if norm(n).split(" ")[-1] == last_tok]
    if len(cands) == 1:
        return cands[0]
    # Several with that surname (the Wrights, the Grahams): need the first name too
    first_tok = norm(first).split(" ")[0] if norm(first) else ""
    cands = [n for n in cands if norm(n).split(" ")[0] == first_tok]
    if len(cands) == 1:
        return cands[0]
    # Surname changed or hyphenated (Mowry -> Mowry-Owens): same first name + one shared surname word
    feed_last = set(norm(last).replace("-", " ").split())
    cands = [n for n in roster_names
             if norm(n).split(" ")[0] == first_tok
             and feed_last & set(norm(n).replace("-", " ").split()[1:])]
    return cands[0] if len(cands) == 1 else None


def match_team(men, teams):
    """men: list of (first,last). teams: roster strings 'A B / C D'. Return team string or None."""
    # Score each team by how many of the men match it by full name (2 pts) or surname (1 pt)
    scores = {}
    for t in teams:
        partners = [p.strip() for p in t.split("/")]
        s = 0
        for first, last in men:
            m = match_name(first, last, partners)
            if m:
                s += 2 if norm(m).split(" ")[0] == norm(first).split(" ")[0] else 1
        if s:
            scores[t] = s
    if not scores:
        return None
    best = max(scores.values())
    top = [t for t, s in scores.items() if s == best]
    return top[0] if len(top) == 1 else None


def parse_event(code, entries, roster):
    """entries: feed list for one event/round. Returns ({name: money}, problems)."""
    names = roster[CODES[code]]
    out, problems = {}, []
    if code == "TR":
        teams = {}
        for e in entries:
            teams.setdefault(e.get("TeamId"), []).append(e)
        for tid, members in teams.items():
            pay = max(round(float(m.get("Payoff") or 0), 2) for m in members)
            men = [(c.get("FirstName"), c.get("LastName")) for m in members for c in m.get("Contestant") or []]
            team = match_team(men, names)
            if team is None:
                if pay > 0:
                    problems.append(f"Team Roping: couldn't match team {men}")
                continue
            if pay > 0:
                out[team] = pay
    else:
        for e in entries:
            pay = round(float(e.get("Payoff") or 0), 2)
            for c in e.get("Contestant") or []:
                n = match_name(c.get("FirstName"), c.get("LastName"), names)
                if n is None:
                    if pay > 0:
                        problems.append(f"{CODES[code]}: couldn't match {c.get('FirstName')} {c.get('LastName')}")
                    continue
                if pay > 0:
                    out[n] = pay
    return out, problems


def build(feed, roster, key, purse):
    """Build one round (key '1'..'10') or the average (key 'Avg').
    Returns (result dict or None if not final yet, reasons, problems)."""
    events = feed["data"]["data"]["Events"]
    result, waiting, problems = {}, [], []
    for code, ev in CODES.items():
        entries = (events.get(code) or {}).get(key) or []
        money, probs = parse_event(code, entries, roster)
        problems += probs
        total = round(sum(money.values()), 2)
        if abs(total - purse) > 1.0:
            waiting.append(f"{ev} pays ${total:,.2f} of ${purse:,.2f}")
        result[ev] = money
    if waiting or problems:
        return None, waiting, problems
    return result, [], []


def round_keys(feed):
    events = feed["data"]["data"]["Events"]
    ks = set()
    for ev in events.values():
        ks |= {k for k in ev if k.isdigit()}
    return sorted(ks, key=int)


def fetch(url=FEED):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (nfr-fantasy-updater)",
                                               "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.loads(r.read().decode("utf-8"))
    if data.get("error") or "Events" not in (data.get("data") or {}).get("data", {}):
        raise FeedError(f"feed returned no events: {str(data)[:300]}")
    return data


def fmt_time(t):
    h = t.hour % 12 or 12
    return f"{t.strftime('%b')} {t.day}, {h}:{t.minute:02d} {'AM' if t.hour < 12 else 'PM'} MT"


def leader(data):
    """Return (player name, total) of the current leader, per the page's scoring (sum of picks' money)."""
    money = {}
    for r in list(data.get("rounds", {}).values()) + ([data["average"]] if data.get("average") else []):
        for ev, m in r.items():
            for n, v in m.items():
                money[(ev, n)] = money.get((ev, n), 0) + v
    best = None
    for pname, p in (data.get("players") or {}).items():
        picks = p.get("picks") or {}
        tot = 0
        for ev, ns in picks.items():
            for n in (ns if isinstance(ns, list) else [ns]):
                tot += money.get((ev, n), 0)
        if best is None or tot > best[1]:
            best = (pname, round(tot, 2))
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "data.json"))
    ap.add_argument("--feed")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--now")
    a = ap.parse_args()

    now = dt.datetime.fromisoformat(a.now) if a.now else mt_now()
    if not a.check and now.date() > LAST_DAY:
        print(f"After {LAST_DAY}: NFR is over, nothing to do.")
        return 0

    with open(a.data) as f:
        data = json.load(f)
    feed = json.load(open(a.feed)) if a.feed else fetch()
    roster = data["roster"]
    report = {"added": [], "waiting": [], "problems": [], "mismatches": []}

    if a.check:
        for rk, posted in sorted(data.get("rounds", {}).items(), key=lambda x: int(x[0])):
            events = feed["data"]["data"]["Events"]
            got = {}
            for code, ev in CODES.items():
                got[ev], probs = parse_event(code, (events.get(code) or {}).get(rk) or [], roster)
                report["problems"] += probs
            for ev in CODES.values():
                a_, b_ = posted.get(ev, {}), got.get(ev, {})
                for n in sorted(set(a_) | set(b_)):
                    if abs(a_.get(n, 0) - b_.get(n, 0)) > 0.02:
                        report["mismatches"].append(f"Round {rk} {ev} {n}: page ${a_.get(n,0):,.2f} vs feed ${b_.get(n,0):,.2f}")
        print(json.dumps(report, indent=1))
        return 1 if (report["mismatches"] or report["problems"]) else 0

    rounds = data.setdefault("rounds", {})
    for rk in round_keys(feed):
        if rk in rounds or int(rk) > 10:
            continue
        got, waiting, probs = build(feed, roster, rk, ROUND_PURSE)
        if got is None:
            report["waiting"] += [f"Round {rk}: {w}" for w in waiting]
            report["problems"] += probs
            break  # rounds go in order; don't skip ahead
        rounds[rk] = got
        report["added"].append(f"Round {rk}")
    if "10" in rounds and not data.get("average"):
        got, waiting, probs = build(feed, roster, "Avg", AVG_PURSE)
        if got is None:
            report["waiting"] += [f"Average: {w}" for w in waiting]
            report["problems"] += probs
        else:
            data["average"] = got
            report["added"].append("Average")

    if report["added"]:
        thru = max(int(k) for k in rounds)
        data["updated"] = f"{'Final' if data.get('average') else f'Thru Round {thru}'} · {fmt_time(now)}"
        with open(a.data, "w") as f:
            f.write(json.dumps(data, indent=1))  # same layout as the hand-edited file
        lead = leader(data)
        report["thru"] = thru
        if lead:
            report["leader"] = f"{lead[0]} ${lead[1]:,.2f}"
    print(json.dumps(report, indent=1))
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"added={','.join(report['added'])}\n")
            f.write(f"thru={report.get('thru','')}\n")
            f.write(f"problems={len(report['problems'])}\n")
    return 2 if report["problems"] else 0


if __name__ == "__main__":
    sys.exit(main())
