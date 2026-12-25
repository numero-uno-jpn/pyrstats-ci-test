"""The Python side of tools/python/chains.mjs: runs each chain (a fit or a seed, then calls) and writes the results.

    python tools/python/chains.py <chains.jsonl> <out.jsonl>
"""

import json
import sys
import warnings
from pathlib import Path

chains, target = sys.argv[1:3]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from replay import decode, encode, names, rs  # noqa: E402

warnings.simplefilter("ignore")

# The functions given as arguments: those of `callbacks` in chains.mjs
callbacks = {
    "rosen": lambda p: 100 * (p[1] - p[0] * p[0]) * (p[1] - p[0] * p[0]) + (1 - p[0]) * (1 - p[0]),
    "rosenGrad": lambda p: [-400 * p[0] * (p[1] - p[0] * p[0]) - 2 * (1 - p[0]), 200 * (p[1] - p[0] * p[0])],
    "quartic": lambda p: total((v - i - 1) * (v - i - 1) * (1 + v * v) for i, v in enumerate(p)),
    "cauchy": lambda x: 1 / (1 + x * x),
    "cubic": lambda x: x * x * x - 2 * x - 5,
    "curves": lambda p: [p[0] * p[1], p[0] * p[0] - p[1], p[1] / (1 + p[0] * p[0])],
    "lotka": lambda t, y, parms: [parms[0] * y[0] - parms[1] * y[0] * y[1], parms[1] * y[0] * y[1] - parms[2] * y[1]],
    "mean": lambda v: total(v) / len(v),
    "range": lambda v: [min(v), max(v)],
    "drift": lambda y, h: [y[-1] + ((i + 1) * (y[-1] - y[0])) / max(1, len(y) - 1) for i in range(int(h))],
    "normalish": lambda p: total((y - p["a"] - p["b"] * i) * (y - p["a"] - p["b"] * i) for i, y in enumerate([1.2, 2.3, 2.9, 4.4, 5.1])) * 2,
    "fixefAndSigma": lambda fit: [*fit.fixef, fit.sigma],
    "fixefOnly": lambda fit: [*fit.fixef],
}


def total(values):
    # (sum() of Python 3.12 and later compensates the rounding, which JS's reduce does not)
    s = 0.0
    for v in values:
        s = s + v
    return s


def argument(a):
    if isinstance(a, dict) and "$cb" in a:
        return callbacks[a["$cb"]]
    if isinstance(a, dict) and any(isinstance(v, dict) and "$cb" in v for v in a.values()):
        return {k: argument(v) for k, v in a.items()}
    return decode(a)


def call(fid, args, first=()):
    info = names[fid]
    values = [*first, *(argument(a) for a in args)]
    kwargs = {}
    if info["options"] is not None and len(values) == info["positional"] + 1 and isinstance(values[-1], dict):
        given = args[-1]
        kwargs = {info["options"].get(k, k): v for k, v in values.pop().items() if not (isinstance(given[k], dict) and "$u" in given[k])}
    while values and values[-1] is None:
        values.pop()
    return getattr(rs, info["name"])(*values, **kwargs)


with open(chains, encoding="utf-8") as lines, open(target, "w", encoding="utf-8") as out:
    for line in lines:
        chain = json.loads(line)
        first, failed = (), None
        try:
            if "fit" in chain:
                first = (call(chain["fit"]["id"], chain["fit"]["args"]),)
            else:
                rs.set_seed(chain["seed"])
        except Exception as e:  # noqa: BLE001
            failed = e
        results, raw = [], []
        for x in chain["calls"]:
            try:
                if failed:
                    raise failed
                raw.append(call(x["id"], x["args"], (raw[x["on"]],) if "on" in x else first))
                results.append({"ret": encode(raw[-1], x.get("ret"))})
            except Exception as e:  # noqa: BLE001
                if len(raw) == len(results):
                    raw.append(None)
                results.append({"throw": {"name": getattr(e, "js_name", type(e).__name__), "message": str(e)}})
        out.write(json.dumps(results) + "\n")
        out.flush()  # (a process that crashes leaves what it had)
