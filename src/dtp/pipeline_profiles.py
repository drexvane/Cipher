"""Structured dataset profiles for the Cipher Pipelines workbench.

The DataFrame summary calculations are adapted from the upstream project
recorded in licenses/provenance.md.
"""

from __future__ import annotations

from math import isfinite
from typing import Any

import pandas as pd


def summarize_columns(frame: pd.DataFrame, dtypes: dict[str, str]) -> list[dict[str, Any]]:
    """Describe the rows inspected, without returning raw cell values."""
    missing = frame.isna().sum()
    unique = frame.nunique()
    numeric = frame.select_dtypes(include="number")
    stats = numeric.describe() if not numeric.empty else pd.DataFrame()
    return [
        {
            "name": name,
            "type": dtypes[name],
            "missing": int(missing[name]),
            "missing_pct": round(float(missing[name]) * 100 / len(frame), 2) if len(frame) else None,
            "distinct": int(unique[name]),
            **{
                key: float(stats.at[key, name])
                if name in stats and isfinite(stats.at[key, name]) else None
                for key in ("min", "mean", "max")
            },
        }
        for name in frame.columns
    ]
