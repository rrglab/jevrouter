"""Local, decision-only solver for JevRouter's bounded hourly energy scenario."""
import json
import sys

from gekko import GEKKO, __version__


def solve(p):
    if __version__ != "2.0.0":
        raise RuntimeError("GEKKO version mismatch")
    if p["solver"] not in ("EOPT", "CPOPT", "APOPT"):
        raise ValueError("unsupported solver")
    n = len(p["costs"])
    if not 1 <= n <= 24 or len(p["enabled"]) != n:
        raise ValueError("invalid horizon")
    m = GEKKO(remote=False)
    try:
        m.options.SOLVER = p["solver"]
        m.options.MAX_TIME = 5
        x = [m.Var(value=0, lb=0, ub=int(ok), integer=True) for ok in p["enabled"]]
        m.Equation(sum(x) == p["required"])
        for d in p["deadlines"]:
            m.Equation(sum(x[:d["bySlot"]]) >= d["minActiveHours"])
        k = p["maxConsecutive"] + 1
        for i in range(n - k + 1):
            m.Equation(sum(x[i:i+k]) <= k-1)
        m.Minimize(sum(c*v for c, v in zip(p["costs"], x)))
        m.solve(disp=False)
        return {
            "version": __version__,
            "solver": p["solver"],
            "appStatus": m.options.APPSTATUS,
            "termination": getattr(getattr(m, "_eopt_result", None), "termination", None),
            "schedule": [float(v.value[0]) for v in x],
        }
    finally:
        m.cleanup()


if __name__ == "__main__":
    try:
        result = solve(json.load(sys.stdin))
        print(json.dumps(result, allow_nan=False))
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
