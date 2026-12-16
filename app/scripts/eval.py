"""Live eval: writes the handoff for every sample patient in the running app and grades it against
test-data/patients/<slug>/expected.json.

Start the app first (npm run dev) with your Sully keys in .env.local, then:
    python3 scripts/eval.py                   # all 8 patients
    python3 scripts/eval.py --set fresh       # 4 more charts the rules were not tuned on (test-data/fresh/)
    python3 scripts/eval.py --only 01,04      # some of them (prefixes)
    python3 scripts/eval.py --set hard        # 6 charts written around what two independent reviews broke (test-data/hard/)
    python3 scripts/eval.py --runs 2          # each patient twice (fresh each time)
    python3 scripts/eval.py --record-demo     # also save demo-results.json (the first passing run of each sample)
    python3 scripts/eval.py --keep            # leave the patients in the app (by default they are deleted)

Every run adds the sample again, so Text to JSON and M1 are paid each time.

Per patient it checks:
  severity   the final level is one the answer key accepts
  code       the code status shown is the right one
  open       every open task and pending result in the key is on the action list, with its due time
  extra      every action is one of the key's open items, or one it allows
  plans      every if/then plan in the key is there, and "no plan" is said exactly when the chart has none
  closed     nothing the key says is done or replaced is on the action list
  must_not   no phrase the chart does not support, or that was replaced, or that is about another patient
  flags      every problem in the chart the key lists was flagged for the clinician
  checks     the draft passed every plain-code check (after at most one rewrite)
  numbers    this script's own check: every number in the handoff is in the chart (a second look)
A patient passes when all of these hold. It reports the cost (Text to JSON $0.05 per request, M1 $1.50 /
$4.60 per 1M tokens) and the time, and writes eval/RESULTS.md.

The same team wrote these charts and their answer keys, so this is a smoke test, not validation.
"""
import argparse
import datetime as dt
import http.cookiejar
import json
import os
import re
import sys
import time
import urllib.request

APP = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(APP, "eval")

ap = argparse.ArgumentParser()
ap.add_argument("--base", default="http://localhost:3000")
ap.add_argument("--email", default="dr.rivera@example.com")
ap.add_argument("--password", default="change-me")
ap.add_argument("--only", default="")
ap.add_argument("--runs", type=int, default=1)
ap.add_argument("--record-demo", action="store_true")
ap.add_argument("--keep", action="store_true")
ap.add_argument("--set", default="patients", choices=["patients", "fresh", "hard"])
args = ap.parse_args()
SAMPLES = os.path.join(APP, "test-data", args.set)

jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def call(method, path, body=None, timeout=300):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(args.base + path, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with opener.open(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def cost_of(calls):
    live = [c for c in calls if c.get("ok") and not c.get("demo")]
    t2j = sum(1 for c in live if "text-to-json" in c["path"])
    m1 = sum(((c.get("usage") or {}).get("promptTokens", 0) * 1.5 + (c.get("usage") or {}).get("completionTokens", 0) * 4.6) / 1e6 for c in live if "chat" in c["path"])
    return t2j * 0.05, m1, t2j, sum(1 for c in live if "chat" in c["path"])


def run(slug):
    body = {"sample": slug}
    if args.set != "patients":
        s = json.load(open(os.path.join(SAMPLES, slug, "patient.json")))
        body = {**s["patient"], "date": s["date"], "handoffAt": s["handoffAt"], "chart": open(os.path.join(SAMPLES, slug, "chart.md")).read()}
    st, got = call("POST", "/api/handoffs", body)
    if st != 201:
        return None, 0, f"add {st}: {got}"
    hid = got["id"]
    t0 = time.time()
    st, got = call("POST", f"/api/handoffs/{hid}/write", {})
    if st != 200:
        return None, time.time() - t0, f"write {st}: {got}"
    h = None
    while time.time() - t0 < 300:
        time.sleep(2)
        _, got = call("GET", f"/api/handoffs/{hid}")
        h = got.get("handoff")
        if h and h["run"]["status"] in ("done", "error"):
            break
    if not args.keep:
        call("DELETE", f"/api/handoffs/{hid}")
    return h, time.time() - t0, None


def nums(text):
    t = re.sub(r"(\d),(?=\d{3}\b)", r"\1", text)
    return {float(x) for x in re.findall(r"\d+(?:\.\d+)?", t)}


def has(text, group):
    """Every word of the key's "any" list is an alternative; one of them is enough."""
    low = text.lower()
    return any(g.lower() in low for g in group)


def grade(h, exp):
    r = h["read"]
    d = r["draft"]
    fails = []
    level = r["severity"]["level"]
    if level not in exp["accept"]:
        fails.append(f"severity {level}, expected {exp['severity']}")
    code = (r.get("codeStatus") or {}).get("code")
    if code != exp["code_status"]:
        fails.append(f"code status {code}, expected {exp['code_status']}")
    acts = d["actions"]
    for o in exp["open"]:
        hit = [a for a in acts if has(a["text"], o["any"])]
        if not hit:
            seen_by_app = any(f["kind"] == "unread" and has(f["text"], o["any"]) for f in r["flags"])
            fails.append(f"missing: {o['name']}" + (" (the app flagged the line)" if seen_by_app else ""))
        elif o.get("due") and not any(a["due"] == o["due"] for a in hit):
            fails.append(f"{o['name']}: due {hit[0]['due'] or 'none'}, expected {o['due']}")
    # Nothing extra: every action is one of the key's open items, or one it allows.
    known = [o["any"] for o in exp["open"]] + [exp.get("also_ok", [])]
    for a in acts:
        if not any(has(a["text"], g) for g in known):
            fails.append(f'not an open item: "{a["text"]}"')
    seen = [a["text"].lower() + a["due"] for a in acts]
    if len(acts) > len(exp["open"]) + len(exp.get("also_ok", [])) or len(set(seen)) != len(seen):
        fails.append(f"{len(acts)} actions, the key has {len(exp['open'])}")
    real = [w for w in d["watch"] if w.get("by") != "app"]
    for p in exp["plans"]:
        if not any(has(f"{w['if']} {w['then']}", p["any"]) for w in real):
            fails.append(f"missing plan: {p['name']}")
    if len(real) != len(exp["plans"]):
        fails.append(f"{len(real)} plans, the chart has {len(exp['plans'])}")
    if exp["no_plan"] != any(w.get("by") == "app" for w in d["watch"]):
        fails.append("no-plan line " + ("missing" if exp["no_plan"] else "added by mistake"))
    for c in exp.get("closed", []):
        hit = [a["text"] for a in acts if has(a["text"], c["any"])]
        if hit:
            fails.append(f"already done: {hit[0]}")
    full = "\n".join([x["text"] for x in d["summary"]] + [a["text"] for a in acts] + [f"If {w['if']}, {w['then']}" for w in d["watch"]])
    for bad in exp["must_not"]:
        if bad.lower() in full.lower():
            fails.append(f'says "{bad}"')
    kinds = {f["kind"] for f in r["flags"]}
    for k in exp["flags"]:
        if k not in kinds:
            fails.append(f"not flagged: {k}")
    if not d["passed"]:
        fails.append("draft failed: " + "; ".join(i["text"] for i in d["issues"]))
    allowed = nums(h["chartText"]) | nums(f"{h['patient'].get('age', '')} {h['patient']['room']}")
    extra = sorted(n for n in nums(full) if n not in allowed)
    if extra:
        fails.append(f"numbers not in the chart: {', '.join(f'{n:g}' for n in extra)}")
    return fails


def main():
    status, _ = call("POST", "/api/auth/login", {"email": args.email, "password": args.password})
    if status != 200:
        sys.exit(f"login failed ({status})")
    only = [p for p in args.only.split(",") if p]
    slugs = sorted(s for s in os.listdir(SAMPLES) if os.path.isdir(os.path.join(SAMPLES, s)) and (not only or any(s.startswith(p) for p in only)))
    rows, total_t2j, total_m1, passed, n = [], 0.0, 0.0, 0, 0
    os.makedirs(OUT, exist_ok=True)
    recorded = set()  # demo mode replays the first passing run of each sample
    for run_i in range(args.runs):
        for slug in slugs:
            exp = json.load(open(os.path.join(SAMPLES, slug, "expected.json")))
            h, secs, err = run(slug)
            n += 1
            if err or not h or h["run"]["status"] != "done":
                why = err or (h or {}).get("run", {}).get("error", {}).get("message", "no result")
                rows.append((slug, run_i + 1, False, "error", "", why, secs, 0, 0, ""))
                print(f"{slug} run {run_i + 1}: ERROR {why}")
                continue
            fails = grade(h, exp)
            r, d = h["read"], h["read"]["draft"]
            level, plain = r["severity"]["level"], r["severity"]["plain"]
            t2j, m1, nt, nm = cost_of(h["calls"])
            total_t2j += t2j
            total_m1 += m1
            ok = not fails
            passed += ok
            rows.append((slug, run_i + 1, ok, level, plain, "; ".join(fails), secs, nt, nm, str(d["attempts"])))
            print(f"{slug} run {run_i + 1}: {'PASS' if ok else 'FAIL'} {level} (rules {plain}) {secs:.1f}s {'; '.join(fails)}")
            if args.keep:
                json.dump(h, open(os.path.join(APP, "data", f"eval-{slug}-{run_i + 1}.json"), "w"), indent=1)
            if args.record_demo and args.set == "patients" and ok and slug not in recorded:
                recorded.add(slug)
                rec = {"read": {r["key"]: r["raw"]}, "drafts": {r["draftKey"]: r["m1"]}}
                json.dump(rec, open(os.path.join(SAMPLES, slug, "demo-results.json"), "w"), indent=2, ensure_ascii=False)

    lines = [
        "# Eval results",
        "",
        f"Run {dt.datetime.now().strftime('%Y-%m-%d %H:%M')} against {args.base}. {passed} of {n} passed. Cost ${total_t2j + total_m1:.3f} (Text to JSON ${total_t2j:.2f}, M1 ${total_m1:.3f}).",
        "",
        "| Patient | Run | Result | Severity | Rules alone | M1 attempts | Calls (T2J / M1) | Time | Notes |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for slug, ri, ok, level, plain, notes, secs, nt, nm, att in rows:
        lines.append(f"| {slug} | {ri} | {'Pass' if ok else 'Fail'} | {level} | {plain} | {att} | {nt} / {nm} | {secs:.1f} s | {notes} |")
    lines += ["", "The same team wrote these charts and their answer keys, so this is a smoke test, not validation.", ""]
    open(os.path.join(OUT, "RESULTS.md" if args.set == "patients" else f"RESULTS-{args.set.upper()}.md"), "w").write("\n".join(lines))
    print(f"\n{passed} of {n} passed. ${total_t2j + total_m1:.3f}")
    sys.exit(0 if passed == n else 1)


main()
