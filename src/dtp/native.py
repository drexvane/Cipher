"""Bindings for the packaged Rust core. Source and server builds can run without it."""

import ctypes as c
import os
import sys
from pathlib import Path

_emit = c.CFUNCTYPE(None, c.c_char_p)


def _load():
    if os.environ.get("CIPHER_NATIVE") != "1":
        return None
    if getattr(sys, "frozen", False):
        base = Path(sys.executable).parent
    else:
        profile = os.environ.get("CIPHER_DEV_PROFILE", "release")
        if profile not in ("debug", "release"):
            raise ValueError("Invalid native build profile")
        base = Path(__file__).resolve().parents[2] / "target" / profile
    core = c.CDLL(str(base / "cipher_core.dll"))
    core.scan.argtypes = [c.c_char_p, c.c_char_p, _emit]
    core.scan.restype = c.c_int
    core.subject.argtypes = [c.c_char_p, c.c_char_p, _emit]
    core.subject.restype = c.c_int
    core.matches.argtypes = [c.c_char_p, c.c_char_p, c.c_char_p]
    core.matches.restype = c.c_int
    return core


core = _load()


def scan(root, extensions):
    paths = []
    if core.scan(str(root).encode(), "\n".join(extensions).encode(), _emit(paths.append)) != 1:
        raise OSError("Cannot scan the workspace folder.")
    return sorted((p.decode() for p in paths), key=str.casefold)


def count_plan(question, warehouse, catalog):
    from . import metrics
    from .agent.plan import Plan

    result = []
    mode = core.subject(question.casefold().encode(), (catalog.name or "").casefold().encode(), _emit(result.append))
    if mode == 1:
        return Plan(metrics=["row_count"])
    if mode != 2:
        return None
    where = {}
    for key, dim in catalog.dimensions.items():
        label = dim.label.casefold().encode()
        # Skip irrelevant columns before fetching distinct values from DuckDB.
        kind = core.matches(result[0], label, None)
        if kind == 0 and len(catalog.dimensions) > 30:
            return None
        if kind < 0:
            continue
        values = metrics.dimension_values(warehouse, key, limit=100, catalog=catalog)
        selected = [v for v in values if core.matches(result[0], label, v.strip().casefold().encode()) == 1]
        if selected:
            where[key] = selected
    if len(where) == 1:
        return Plan(metrics=["row_count"], where=where)
    return None
