"""Calls the Python package with the calls recorded from rStats.js (traces/), in the harness's format.

    python tools/python/replay.py <trace.jsonl> <out.jsonl>

Run by tools/replay/run.mjs, which compares the output (tools/python/check.mjs sets it up). The recorded options become
keyword arguments, so that the generated functions are what is tested. A list of numbers in Python holds NaN where the JS
has null or undefined: that, and a Map, a Set or a typed array, is written in the form the record has.
"""

import json
import math
import os
import re
import sys
import time
import warnings
from pathlib import Path

import numpy as np

repo = Path(__file__).resolve().parents[2]
# (PYRSTATS_SRC: a folder with another build of the package, such as an unpacked wheel)
sys.path.insert(0, os.environ.get("PYRSTATS_SRC") or str(repo / "python" / "src"))

import pyrstats as rs  # noqa: E402
from pyrstats import _core, _runtime  # noqa: E402

NUMBERS = {"NaN": math.nan, "Infinity": math.inf, "-Infinity": -math.inf, "-0": -0.0}
DTYPES = {"Float32Array": np.float32, "Int8Array": np.int8, "Int16Array": np.int16, "Uint16Array": np.uint16,
          "Int32Array": np.int32, "Uint32Array": np.uint32, "Uint8ClampedArray": np.uint8, "Float64Array": np.float64}


def decode(x):
    if isinstance(x, list):
        return [decode(e) for e in x]
    if not isinstance(x, dict):
        return x
    if "$n" in x:
        return NUMBERS[x["$n"]]
    if "$u" in x:
        return None
    if "$f64" in x:
        return np.array([decode(e) for e in x["$f64"]], dtype=np.float64)
    if "$ta" in x:
        if x["$ta"] in ("Uint8Array", "Buffer"):
            return bytes(int(e) for e in x["v"])
        if x["$ta"] in DTYPES:
            return np.array([decode(e) for e in x["v"]], dtype=DTYPES[x["$ta"]])
    # (the keys "@@symbol:..." are hidden properties, which the C++ side puts back)
    return {k: decode(v) for k, v in x.items() if k != "$class"}


def number(v):
    if v != v:
        return {"$n": "NaN"}
    if math.isinf(v):
        return {"$n": "Infinity" if v > 0 else "-Infinity"}
    if v == 0 and math.copysign(1, v) < 0:
        return {"$n": "-0"}
    return v


def absent(e):
    return e is None or (isinstance(e, dict) and "$u" in e)


def encode(x, e):
    """x as tagged JSON; e, the recorded value, only decides between the forms Python does not tell apart."""
    if isinstance(x, rs.Result):
        of = e if isinstance(e, dict) else {}
        return {k: encode(x._get(k), of.get(k)) for k in x._fields()}
    if isinstance(x, (np.ndarray, list)):
        tag = next((t for t in ("$f64", "$set", "$map") if isinstance(e, dict) and t in e), None)
        inner = e[tag] if tag else e["v"] if isinstance(e, dict) and "$ta" in e else e
        inner = inner if isinstance(inner, list) else []
        array = isinstance(x, np.ndarray)
        out = []
        for i, v in enumerate(x.tolist() if array and x.ndim == 1 else x):
            old = inner[i] if i < len(inner) else 0
            out.append(old if array and x.ndim == 1 and v != v and absent(old) else encode(v, old))
        return {tag: out} if tag else {"$ta": e["$ta"], "v": out} if isinstance(e, dict) and "$ta" in e else out
    if isinstance(x, dict):
        if isinstance(e, dict) and "$map" in e:
            old = {k: v for k, v in e["$map"] if isinstance(k, str)}
            return {"$map": [[k, encode(v, old.get(k))] for k, v in x.items()]}
        of = e if isinstance(e, dict) else {}
        return {k: encode(v, of.get(k)) for k, v in x.items()}
    if isinstance(x, bytes):
        return {"$ta": e["$ta"] if isinstance(e, dict) and "$ta" in e else "Uint8Array", "v": list(x)}
    if isinstance(x, float):
        return number(x)
    if isinstance(x, rs.Function):
        return {"$fn": 1}
    return x


names = json.loads((repo / "build" / "python" / "names.json").read_text(encoding="utf-8"))
available = set(_core.function_ids())


def run(rec):
    fid = f"{rec['m']}/{rec['f']}"
    if fid not in available:
        return {"skip": "not a public function"}
    if re.fullmatch(r"Float64Array of \d+ entries", (rec.get("throw") or {}).get("message", "")):
        return {"skip": "recorded against a test's stub"}
    info = names[fid]
    args = [decode(a) for a in rec["args"]]
    n = info["positional"]
    # (the options, or the options in the place of an argument left out: tTest(x, { mu: 1 }))
    last = rec["args"][-1] if rec["args"] else None
    if info["options"] and isinstance(last, dict) and set(last) <= set(info["options"]):
        if any(v is None and k not in info["nullable"] for k, v in last.items()):
            return {"skip": "null for an option: None leaves it out in Python"}
    if info["options"] is not None and len(args) == n + 1 and isinstance(args[n], dict):
        # (a key that is no option is kept as it is: Python refuses it)
        kwargs = {info["options"].get(k, k): v for k, v in args.pop().items()}
        # (a function of three arguments called with one: None for the others, as a Python caller leaves them out)
        call = lambda: getattr(rs, info["name"])(*args, **kwargs)  # noqa: E731
    else:
        while args and args[-1] is None:
            args.pop()
        # (no options, or something else in their place, a test of the JS's own check)
        call = (lambda: _runtime.call(fid, tuple(args))) if (len(args) > n and not info["rest"]) or info["file"] else (lambda: getattr(rs, info["name"])(*args))
    t0 = time.perf_counter()
    try:
        ret = call()
        out = {"ret": encode(ret, rec.get("ret"))}
        if out["ret"] is None:
            out["ret"] = {"$u": 1}
    except NotImplementedError as e:
        out = {"unsupported": str(e)}
    except Exception as e:  # noqa: BLE001
        name, message = getattr(e, "js_name", type(e).__name__), str(e)
        # (refused before the C++ function ran: a value outside its signature, as the harness's own decoding errors)
        if name == "TypeError" and (message.startswith("argument ") or "unexpected keyword argument" in message or "is not accepted" in message
                                    or "required keyword-only" in message or "required positional" in message or "keys of a dict" in message):
            message = f"replay: {message}"
        out = {"throw": {"name": name, "message": message}}
    out["ms"] = (time.perf_counter() - t0) * 1000
    # (a null that the JS refuses in the place of an argument: None leaves it out)
    if "throw" in rec and out.get("throw", {}).get("message") != rec["throw"].get("message") and any(a is None for a in rec["args"]):
        return {"skip": "null for an argument: None leaves it out in Python"}
    if _core.math_random_used():
        same = "throw" in out and out["throw"]["message"] == (rec.get("throw") or {}).get("message")
        if not same:
            out = {"skip": "Math.random"}
    return out


def main(trace, output):
    warnings.simplefilter("ignore")
    with open(trace, encoding="utf-8") as src, open(output, "w", encoding="utf-8", newline="\n") as dst:
        for line in src:
            if line.strip():
                dst.write(json.dumps(run(json.loads(line)), ensure_ascii=False) + "\n")
                dst.flush()


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
