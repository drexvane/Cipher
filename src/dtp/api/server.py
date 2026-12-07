"""FastAPI Backend for Cipher IDE Control Room & Agent Web Experience.

Directly bridges the analytical core (Warehouse, Ingest, Schema Discovery, Catalog,
Agent Session, Pipeline Stages, Validation Rules, and Export) to the desktop IDE.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import io
import logging
import shutil
import sys
from contextvars import ContextVar
from dataclasses import asdict, dataclass, field
from uuid import uuid4
import json
import mimetypes
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd
from anyio import Lock
from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, Response
import plotly
from pydantic import BaseModel

from .. import (
    drilldown,
    export,
    ingest,
    metrics as M,
    validate,
    versioning,
    warehouse,
)
from ..agent import Session, client, plan
from .storage import read_json, write_file, write_json
from ..agent.prompts import get_follow_up_suggestions, get_starter_prompts

REPO_ROOT = Path(sys._MEIPASS) if getattr(sys, "frozen", False) else Path(__file__).resolve().parents[3]
WEB_DIR = REPO_ROOT / "cipher-ui"
SAMPLE_DIR = REPO_ROOT / "data" / "sample_datasets"
SAMPLE_DATASET_PATH = SAMPLE_DIR / "cybersecurity_threat_logs.csv"
SUPPORTED_FILES = {".csv", ".tsv", ".xlsx"}
MAX_UPLOAD_BYTES = 50 * 1024 * 1024
COOKIE = "cipher_workspace"
log = logging.getLogger(__name__)

app = FastAPI(title="Cipher Analytics API", version="1.1.0")


@dataclass
class Workspace:
    root: Path
    lock: Lock = field(default_factory=Lock)
    warehouse: warehouse.Warehouse | None = None
    session: Session | None = None
    active_dataset_name: str = "Empty workspace"
    active_table_name: str = "dataset"
    active_file_path: str = ""
    active_snapshot_id: str | None = None
    validation_status: str = "unvalidated"
    row_count: int = 0
    col_count: int = 0
    quality_score: float | None = None
    profile_summary: dict[str, Any] = field(default_factory=dict)
    candidate_joins: list[dict[str, Any]] = field(default_factory=list)
    latest_pipeline: dict[str, Any] | None = None
    validation: dict[str, Any] | None = None
    dictionary: dict[str, Any] = field(default_factory=dict)
    source_paths: list[str] = field(default_factory=list)
    conversation_id: str | None = None
    session_turns: list[dict[str, Any]] = field(default_factory=list)
    restored: bool = False
    recovery_message: str | None = None
    dataset_id: str | None = None
    preferences: dict[str, str] = field(default_factory=dict)
    saved_dataset: dict[str, Any] = field(default_factory=dict)
    conversations: dict[str, Session] = field(default_factory=dict)

    def __post_init__(self) -> None:
        stored = read_json(self.root / "workspace.json")
        if stored.get("version") == 1:
            self.saved_dataset = stored.get("dataset") or {}
            self.session_turns = stored.get("turns") or []
            self.preferences = stored.get("preferences") or {}
            self.conversation_id = stored.get("conversation_id")


_current: ContextVar[Workspace] = ContextVar("cipher_workspace")
_workspaces: dict[str, Workspace] = {}


class WorkspaceProxy:
    def __getattr__(self, name: str) -> Any:
        return getattr(_current.get(), name)

    def __setattr__(self, name: str, value: Any) -> None:
        setattr(_current.get(), name, value)


state = WorkspaceProxy()


def authenticated_user(request: Request, users: dict[str, str]) -> str | None:
    scheme, _, encoded = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "basic":
        return None
    try:
        name, password = base64.b64decode(encoded, validate=True).decode().split(":", 1)
    except (ValueError, UnicodeError, binascii.Error):
        return None
    expected = users.get(name)
    if expected and hmac.compare_digest(password.encode(), expected.encode()):
        return name
    return None


@app.middleware("http")
async def select_workspace(request: Request, call_next):
    users_json = os.environ.get("CIPHER_WORKSPACE_USERS")
    if users_json:
        if request.url.scheme != "https":
            return JSONResponse({"detail": "Shared workspaces require HTTPS."}, status_code=403)
        try:
            users = json.loads(users_json)
            if not isinstance(users, dict) or not all(
                isinstance(name, str) and isinstance(password, str) and password
                for name, password in users.items()
            ):
                raise ValueError("Invalid workspace credentials")
        except ValueError:
            log.error("CIPHER_WORKSPACE_USERS needs a JSON object of usernames and passwords")
            return JSONResponse({"detail": "Shared workspaces are misconfigured."}, status_code=503)
        username = authenticated_user(request, users)
        if username is None:
            return JSONResponse(
                {"detail": "Sign in to open your workspace."}, status_code=401,
                headers={"WWW-Authenticate": 'Basic realm="Cipher", charset="UTF-8"'},
            )
        workspace_id = "user-" + hashlib.sha256(username.encode()).hexdigest()
        new_cookie = False
    else:
        if request.url.hostname not in {"localhost", "127.0.0.1", "::1"} or (
            request.client and request.client.host not in {"127.0.0.1", "::1"}
        ):
            return JSONResponse({"detail": "Cipher requires a local connection."}, status_code=403)
        workspace_id = request.cookies.get(COOKIE, "")
        new_cookie = len(workspace_id) != 32 or any(c not in "0123456789abcdef" for c in workspace_id)
        if new_cookie:
            workspace_id = uuid4().hex

    if not request.url.path.startswith("/api/") and request.url.path != "/":
        return await call_next(request)

    origin = request.headers.get("origin")
    if origin and origin != str(request.base_url).rstrip("/"):
        return JSONResponse({"detail": "Request origin does not match Cipher."}, status_code=403)

    if workspace_id not in _workspaces:
        root = Path(os.environ.get("CIPHER_WORKSPACE_DIR", REPO_ROOT / "data" / "workspaces"))
        _workspaces[workspace_id] = Workspace(root / workspace_id)
    workspace = _workspaces[workspace_id]
    token = _current.set(workspace)
    try:
        async with workspace.lock:
            response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        if new_cookie:
            response.set_cookie(COOKIE, workspace_id, httponly=True, samesite="strict",
                                secure=request.url.scheme == "https", max_age=365 * 86400)
        return response
    finally:
        _current.reset(token)


def workspace_file(path: str) -> Path:
    prefixes = {"data/raw/": state.root / "uploads", "data/sample_datasets/": SAMPLE_DIR}
    normalized = path.replace("\\", "/")
    for prefix, root in prefixes.items():
        if normalized.startswith(prefix):
            filename = normalized.removeprefix(prefix)
            target = root / filename
            if filename and "/" not in filename and target.resolve().parent == root.resolve():
                if target.is_file() and target.suffix.lower() in SUPPORTED_FILES:
                    return target
    raise HTTPException(status_code=404, detail="Workspace file not found.")


DATASET_FIELDS = (
    "active_dataset_name", "active_table_name", "active_file_path", "active_snapshot_id",
    "validation_status", "row_count", "col_count", "quality_score", "profile_summary",
    "candidate_joins", "latest_pipeline", "validation", "dictionary", "source_paths", "dataset_id",
)


def dataset_metadata() -> dict[str, Any]:
    return {name: getattr(state, name) for name in DATASET_FIELDS}


def persist_workspace() -> None:
    if state.restored:
        state.saved_dataset = dataset_metadata()
    write_json(state.root / "workspace.json", {
        "version": 1, "dataset": state.saved_dataset, "turns": state.session_turns,
        "preferences": state.preferences, "conversation_id": state.conversation_id,
    })


def answer_file(answer_id: str, extension: str) -> Path:
    return state.root / "answers" / f"{answer_id}.{extension}"


def remove_answer_files(answer_id: str) -> None:
    for extension in ("csv", "md", "html", "json"):
        answer_file(answer_id, extension).unlink(missing_ok=True)


def _get_model(wh: warehouse.Warehouse | None = None):
    cat = getattr(wh, "catalog", None) if wh else None
    return client.select_model(catalog=cat)


def prepare_dataset(sources: list[tuple[bytes, str]]):
    if len(sources) == 1:
        content, filename = sources[0]
        result = ingest.ingest_tabular(content, filename)
        return result.warehouse, result.table_name, {result.table_name: result}, []
    result = ingest.ingest_multiple_tabular(sources)
    return result.warehouse, result.primary_table, result.results, result.candidate_joins


def activate_dataset(prepared, paths: list[str], snapshot_id: str | None = None,
                     preferred_table: str | None = None) -> None:
    wh, primary, tables, joins = prepared
    cells = sum(t.profile.n_cells for t in tables.values())
    missing = sum(t.profile.n_missing_cells for t in tables.values())
    replace_warehouse(wh)
    state.restored = True
    state.recovery_message = None
    state.dataset_id = snapshot_id or uuid4().hex
    state.active_dataset_name = paths[0].rsplit("/", 1)[-1] if len(paths) == 1 else f"{len(paths)} tables"
    state.active_snapshot_id = snapshot_id
    state.source_paths = paths
    state.row_count = sum(t.profile.n_rows for t in tables.values())
    state.col_count = sum(t.profile.n_cols for t in tables.values())
    state.quality_score = round(100 * (cells - missing) / cells, 1) if cells else None
    state.profile_summary = {
        "n_rows": state.row_count, "n_cols": state.col_count,
        "tables": list(tables), "sources_by_table": dict(zip(tables, paths)),
        "import_warnings": [f"{name}: {warning}" for name, item in tables.items() for warning in item.warnings],
    }
    state.dictionary = describe_tables(tables)
    state.candidate_joins = [
        {"label": j.label, "reason": j.reason, "confidence": j.confidence,
         "overlap_ratio": j.overlap_ratio} for j in joins
    ]
    state.validation_status = "unvalidated"
    state.validation = None
    state.latest_pipeline = None
    select_active_table(preferred_table if preferred_table in tables else primary)


def select_active_table(table: str) -> None:
    wh = state.warehouse
    wh.select_table(table)
    schema = wh.catalog.schema
    manifest_table = wh.manifest.table(table)
    state.active_table_name = table
    state.active_file_path = state.profile_summary.get("sources_by_table", {}).get(table, "")
    state.profile_summary = {
        **state.profile_summary, "measures": list(schema.measure_columns),
        "dimensions": schema.dimension_columns, "temporal": schema.time_columns,
        "active_rows": manifest_table.rows, "active_columns": manifest_table.columns,
    }
    state.session = None
    state.conversation_id = None
    state.conversations.clear()


def describe_tables(tables):
    return {"fields": [
        {"table": name, "name": col.name, "dtype": col.dtype, "role": col.role,
         "missing_pct": col.missing_pct}
        for name, table in tables.items() for col in table.profile.columns
    ]}


def replace_warehouse(wh: warehouse.Warehouse) -> None:
    old = state.warehouse
    state.warehouse = wh
    state.conversations.clear()
    state.session = None
    if old is not None:
        old.close()


def restore_snapshot(snapshot_id: str, metadata: dict[str, Any]) -> None:
    target = state.root / "snapshots" / snapshot_id
    manifest = versioning.read_manifest(target)
    tables = {table.table: table.file for table in manifest.tables}
    primary = metadata.get("active_table_name")
    if primary not in tables:
        primary = max(manifest.tables, key=lambda table: table.rows).table
    names = [primary, *(name for name in tables if name != primary)]
    wh = warehouse.Warehouse.from_tables({
        name: pd.read_parquet(target / tables[name]) for name in names
    })
    wh.manifest = manifest
    replace_warehouse(wh)
    if not metadata:
        schema = wh.catalog.schema
        missing = sum(sum(table.null_counts.values()) for table in manifest.tables)
        cells = sum(table.rows * table.columns for table in manifest.tables)
        sources = (manifest.notes or "").split(", ") if manifest.notes else []
        metadata = {
            "active_table_name": primary, "active_snapshot_id": snapshot_id, "dataset_id": snapshot_id,
            "source_paths": sources, "active_file_path": sources[0] if sources else "",
            "active_dataset_name": (sources[0].rsplit("/", 1)[-1] if len(sources) == 1 else f"{len(tables)} tables"),
            "row_count": manifest.total_rows, "col_count": sum(t.columns for t in manifest.tables),
            "quality_score": round(100 * (cells - missing) / cells, 1) if cells else None,
            "validation_status": manifest_validation_status(manifest),
            "validation": manifest.validation, "latest_pipeline": None, "candidate_joins": [],
            "profile_summary": {"tables": names, "measures": list(schema.measure_columns),
                                "dimensions": schema.dimension_columns, "temporal": schema.time_columns},
            "dictionary": {"fields": [
                {"table": table.table, "name": column, "dtype": dtype, "role": "attribute",
                 "missing_pct": round(100 * table.null_counts.get(column, 0) / table.rows, 1) if table.rows else None}
                for table in manifest.tables for column, dtype in table.dtypes.items()
            ]},
        }
    for field_name in DATASET_FIELDS:
        if field_name in metadata:
            setattr(state, field_name, metadata[field_name])
    if "sources_by_table" not in state.profile_summary and len(state.source_paths) == len(state.profile_summary.get("tables", [])):
        state.profile_summary["sources_by_table"] = dict(zip(state.profile_summary["tables"], state.source_paths))
    select_active_table(primary)
    state.restored = True
    state.recovery_message = None


def initialize_default_dataset() -> None:
    if state.restored:
        return
    state.restored = True
    saved = state.saved_dataset
    if saved.get("source_paths") or saved.get("active_snapshot_id"):
        try:
            previous_conversation = state.conversation_id
            if saved.get("active_snapshot_id"):
                restore_snapshot(saved["active_snapshot_id"], saved)
            else:
                targets = [workspace_file(path) for path in saved["source_paths"]]
                activate_dataset(prepare_dataset([(p.read_bytes(), p.name) for p in targets]),
                                 saved["source_paths"], preferred_table=saved.get("active_table_name"))
                for name in ("dataset_id", "validation", "validation_status", "latest_pipeline"):
                    setattr(state, name, saved[name])
            state.conversation_id = previous_conversation
            return
        except (HTTPException, OSError, KeyError, ValueError):
            log.exception("Could not reopen the last dataset")
    if SAMPLE_DATASET_PATH.is_file():
        path = f"data/sample_datasets/{SAMPLE_DATASET_PATH.name}"
        prepared = prepare_dataset([(SAMPLE_DATASET_PATH.read_bytes(), SAMPLE_DATASET_PATH.name)])
        activate_dataset(prepared, [path])
    if saved.get("source_paths") or saved.get("active_snapshot_id"):
        state.recovery_message = "The previous dataset could not be reopened. Select a file or a saved snapshot."


def dataset_response() -> dict[str, Any]:
    return {
        "success": True, "dataset_name": state.active_dataset_name,
        "table_name": state.active_table_name, "file_path": state.active_file_path,
        "row_count": state.row_count, "col_count": state.col_count,
        "quality_score": state.quality_score, "profile": state.profile_summary,
        "validation_status": state.validation_status,
        "candidate_joins": state.candidate_joins,
        "starter_prompts": get_starter_prompts(state.warehouse),
    }


def get_column_summaries(wh: warehouse.Warehouse) -> dict[str, Any]:
    """Compute real statistics for measures and dimensions from DuckDB."""
    schema = wh.catalog.schema if hasattr(wh.catalog, "schema") else None
    if not schema or not wh.tables:
        return {"measures": [], "dimensions": []}

    tbl = wh.catalog.name
    measures_info = []
    for m_col in list(schema.measure_columns.keys())[:8]:
        try:
            stats = wh.sql(f'SELECT sum("{m_col}") as total, avg("{m_col}") as average, min("{m_col}") as min_val, max("{m_col}") as max_val FROM "{tbl}"')
            if not stats.empty:
                tot = stats.iat[0, 0]
                avg = stats.iat[0, 1]
                measures_info.append({
                    "name": m_col,
                    "unit": schema.measure_columns.get(m_col, "count"),
                    "total": f"{tot:,.2f}" if isinstance(tot, (int, float)) and tot % 1 != 0 else f"{int(tot):,}" if isinstance(tot, (int, float)) else str(tot),
                    "average": f"{avg:,.2f}" if isinstance(avg, (int, float)) else str(avg),
                })
        except Exception:
            measures_info.append({"name": m_col, "unit": "count", "total": "-", "average": "-"})

    dimensions_info = []
    for d_col in schema.dimension_columns[:8]:
        try:
            top_df = wh.sql(f'SELECT "{d_col}" as val, count(*) as cnt FROM "{tbl}" WHERE "{d_col}" IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 3')
            distinct_cnt = wh.scalar(f'SELECT count(DISTINCT "{d_col}") FROM "{tbl}"')
            dimensions_info.append({
                "name": d_col,
                "cardinality": int(distinct_cnt) if distinct_cnt is not None else len(top_df),
                "top_samples": [str(r["val"]) for _, r in top_df.iterrows() if r["val"]],
            })
        except Exception:
            dimensions_info.append({"name": d_col, "cardinality": 0, "top_samples": []})

    return {"measures": measures_info, "dimensions": dimensions_info}


def apply_control_room_theme_to_figure(figure_json: dict[str, Any]) -> dict[str, Any]:
    """Style Plotly figure into refined dark control-room theme."""
    if not figure_json:
        return figure_json
    layout = figure_json.get("layout", {})
    layout["paper_bgcolor"] = "#080C14"
    layout["plot_bgcolor"] = "#0D1424"
    layout["font"] = {"family": "IBM Plex Sans, sans-serif", "color": "#E2E8F0", "size": 11.5}
    if "title" in layout and isinstance(layout["title"], dict):
        layout["title"]["font"] = {"family": "IBM Plex Sans, sans-serif", "color": "#E2E8F0", "size": 13}
    for ax in ("xaxis", "yaxis", "xaxis2", "yaxis2"):
        if ax in layout and isinstance(layout[ax], dict):
            layout[ax]["gridcolor"] = "rgba(255, 255, 255, 0.06)"
            layout[ax]["linecolor"] = "rgba(255, 255, 255, 0.1)"
            layout[ax]["tickfont"] = {"family": "IBM Plex Mono, monospace", "color": "#94A3B8", "size": 10.5}
    figure_json["layout"] = layout
    return figure_json


def build_7day_failed_login_trend_figure(wh: warehouse.Warehouse) -> dict[str, Any] | None:
    """Build multi-line spline chart for 7-day failed login attempts across departments."""
    if not wh or not wh.tables:
        return None
    tbl = wh.catalog.name
    cols = wh.sql(f'SELECT * FROM "{tbl}" LIMIT 1').columns.tolist()
    if "failed_logins" not in cols or "department" not in cols:
        return None
    try:
        import plotly.graph_objects as go
        date_col = "date" if "date" in cols else ("timestamp" if "timestamp" in cols else None)
        if not date_col:
            return None

        sql = f"""
            SELECT CAST("{date_col}" AS VARCHAR) as period, "department", sum("failed_logins") as val
            FROM "{tbl}"
            WHERE "{date_col}" >= '2026-09-05'
            GROUP BY 1, 2
            ORDER BY 1 ASC
        """
        trend_df = wh.sql(sql)
        if trend_df.empty:
            return None

        fig = go.Figure()
        palette = {
            'Engineering': '#00F0FF',
            'Finance': '#FF3366',
            'DevOps': '#8B5CF6',
            'IT SecOps': '#FFB800',
            'Executive': '#E2E8F0',
            'Human Resources': '#00FF9D',
            'Sales': '#38BDF8',
            'Legal': '#F472B6'
        }

        all_periods = sorted(list(trend_df['period'].unique()))
        depts = list(trend_df['department'].unique())

        for dept in depts:
            sub = trend_df[trend_df['department'] == dept]
            val_map = dict(zip(sub['period'], sub['val']))
            vals = [float(val_map.get(p, 0)) for p in all_periods]
            color = palette.get(dept, '#38BDF8')

            fig.add_trace(go.Scatter(
                x=all_periods,
                y=vals,
                mode='lines+markers',
                name=dept,
                line=dict(shape='spline', smoothing=1.3, width=2.5, color=color),
                marker=dict(size=6, color=color, line=dict(width=1, color='#080C14')),
                hovertemplate=f"<b>{dept}</b><br>Period: %{{x}}<br>Failed Logins: %{{y:,}}<extra></extra>"
            ))

        fig.update_layout(
            title=dict(
                text="<b>7-Day Trend: Failed Login Attempts by Department</b>",
                font=dict(family="IBM Plex Sans, sans-serif", size=13.5, color="#E2E8F0"),
                x=0,
                xanchor="left",
            ),
            paper_bgcolor="#080C14",
            plot_bgcolor="#0D1424",
            font=dict(family="IBM Plex Sans, sans-serif", color="#94A3B8", size=11),
            margin=dict(l=45, r=20, t=40, b=45),
            xaxis=dict(
                gridcolor="rgba(255, 255, 255, 0.06)",
                linecolor="rgba(255, 255, 255, 0.1)",
                tickfont=dict(family="IBM Plex Mono, monospace", color="#94A3B8", size=10),
            ),
            yaxis=dict(
                gridcolor="rgba(255, 255, 255, 0.06)",
                linecolor="rgba(255, 255, 255, 0.1)",
                tickfont=dict(family="IBM Plex Mono, monospace", color="#94A3B8", size=10),
            ),
            legend=dict(
                orientation="h",
                yanchor="bottom",
                y=1.02,
                xanchor="left",
                x=0,
                font=dict(family="IBM Plex Mono, monospace", size=9.5, color="#94A3B8"),
            ),
            hoverlabel=dict(
                bgcolor="#0D1424",
                bordercolor="rgba(255, 255, 255, 0.15)",
                font=dict(family="IBM Plex Mono, monospace", color="#E2E8F0", size=11),
            ),
        )
        return json.loads(fig.to_json())
    except Exception:
        return None


def get_overview_figure(wh: warehouse.Warehouse) -> dict[str, Any] | None:
    """Generate initial real-data overview chart directly from DuckDB."""
    schema = wh.catalog.schema if hasattr(wh.catalog, "schema") else None
    if not schema or not wh.tables:
        return None
    tbl = wh.catalog.name

    # If this is the cybersecurity dataset, return the 7-day failed login trend spline by default!
    if "cyber" in tbl or "threat" in tbl or "failed_logins" in list(schema.measure_columns.keys()):
        trend_fig = build_7day_failed_login_trend_figure(wh)
        if trend_fig:
            return trend_fig

    measures = list(schema.measure_columns.keys())
    dims = schema.dimension_columns
    if not measures or not dims:
        return None
    m = measures[0]
    d = dims[0]
    try:
        df = wh.sql(f'SELECT "{d}" as label, sum("{m}") as val FROM "{tbl}" WHERE "{d}" IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 8')
        if df.empty:
            return None
        import plotly.graph_objects as go
        fig = go.Figure(data=[
            go.Bar(
                x=df["label"],
                y=df["val"],
                marker=dict(
                    color="#00F0FF",
                    line=dict(color="rgba(255, 255, 255, 0.1)", width=1),
                    cornerradius=4,
                ),
                hovertemplate="<b>%{x}</b><br>Total " + m.replace('_', ' ') + ": %{y:,.2f}<extra></extra>",
            )
        ])
        fig.update_layout(
            title=dict(
                text=f"<b>Distribution: Top {d.replace('_', ' ').title()}s by {m.replace('_', ' ').title()}</b>",
                font=dict(family="IBM Plex Sans, sans-serif", size=13.5, color="#E2E8F0"),
                x=0,
                xanchor="left",
            ),
            paper_bgcolor="#080C14",
            plot_bgcolor="#0D1424",
            font=dict(family="IBM Plex Sans, sans-serif", color="#94A3B8", size=11),
            margin=dict(l=45, r=20, t=40, b=40),
            xaxis=dict(
                gridcolor="rgba(255, 255, 255, 0.06)",
                linecolor="rgba(255, 255, 255, 0.1)",
                tickfont=dict(family="IBM Plex Mono, monospace", color="#94A3B8", size=10),
            ),
            yaxis=dict(
                gridcolor="rgba(255, 255, 255, 0.06)",
                linecolor="rgba(255, 255, 255, 0.1)",
                tickfont=dict(family="IBM Plex Mono, monospace", color="#94A3B8", size=10),
            ),
            hoverlabel=dict(
                bgcolor="#0D1424",
                bordercolor="rgba(255, 255, 255, 0.15)",
                font=dict(family="IBM Plex Mono, monospace", color="#E2E8F0", size=11),
            ),
        )
        return json.loads(fig.to_json())
    except Exception:
        return None


def format_size(bytes_num: int) -> str:
    """Format file size in human-readable notation."""
    for unit in ["B", "KB", "MB", "GB"]:
        if bytes_num < 1024.0:
            return f"{bytes_num:3.1f} {unit}" if unit != "B" else f"{bytes_num} B"
        bytes_num /= 1024.0
    return f"{bytes_num:.1f} TB"


# Request / Response Models
class AskRequest(BaseModel):
    question: str
    conversation_id: str | None = None


class LoadWorkspaceRequest(BaseModel):
    path: str


class SelectTableRequest(BaseModel):
    table_name: str


class PreferencesRequest(BaseModel):
    theme: str


class PipelineRunRequest(BaseModel):
    stop_after: str | None = None
    force: bool = False


# API Endpoints


@app.get("/api/status")
def get_status(compact: bool = False) -> dict[str, Any]:
    initialize_default_dataset()
    wh = state.warehouse
    starter_prompts = get_starter_prompts(wh) if wh else []
    if "cyber" in state.active_table_name or "threat" in state.active_table_name:
        starter_prompts = [
            "Total failed logins by user id",
            "Count of events by threat category",
            "Average risk score by department",
        ]
    column_summaries = get_column_summaries(wh) if wh and not compact else {"measures": [], "dimensions": []}
    overview_fig = get_overview_figure(wh) if wh and not compact else None

    return {
        "dataset_name": state.active_dataset_name,
        "table_name": state.active_table_name,
        "file_path": state.active_file_path,
        "snapshot_id": state.active_snapshot_id,
        "validation_status": state.validation_status,
        "row_count": state.row_count,
        "col_count": state.col_count,
        "quality_score": state.quality_score,
        "profile": state.profile_summary,
        "column_summaries": column_summaries,
        "overview_figure": overview_fig,
        "starter_prompts": starter_prompts,
        "candidate_joins": state.candidate_joins,
        "has_active_log": bool(state.session and state.session.log),
        "conversation_id": state.conversation_id,
        "latest_pipeline": state.latest_pipeline,
        "recovery_message": state.recovery_message,
        "source_paths": state.source_paths,
    }


@app.get("/api/sessions")
def get_sessions() -> dict[str, Any]:
    """Return the current process's agent activity as a compact session list."""
    initialize_default_dataset()
    return {"sessions": state.session_turns}


@app.delete("/api/sessions/{session_id}")
def delete_session_endpoint(session_id: str) -> dict[str, Any]:
    """Delete a single session turn by ID."""
    previous = state.session_turns
    remaining = [turn for turn in previous if turn["id"] != session_id]
    if len(remaining) != len(state.session_turns):
        state.session_turns = remaining
        deleted = next(turn for turn in previous if turn["id"] == session_id)
        conversation = deleted["conversation_id"]
        state.conversations.pop(conversation, None)
        if state.conversation_id == conversation and not any(turn["conversation_id"] == conversation for turn in remaining):
            state.conversation_id = None
            state.session = None
        persist_workspace()
        remove_answer_files(session_id)
    return {"ok": True, "remaining": len(state.session_turns)}


@app.get("/api/preferences")
def get_preferences() -> dict[str, str]:
    return state.preferences


@app.put("/api/preferences")
def set_preferences(payload: PreferencesRequest) -> dict[str, str]:
    if payload.theme not in {"light", "dark", "system"}:
        raise HTTPException(status_code=422, detail="Choose light, dark, or system theme.")
    state.preferences["theme"] = payload.theme
    persist_workspace()
    return state.preferences


def manifest_validation_status(manifest: versioning.Manifest) -> str:
    validation = manifest.validation
    if not validation:
        return "unvalidated"
    if validation.get("ok") is False or validation.get("forced"):
        return "failed"
    return "warning" if validation.get("counts", {}).get("warned") else "passed"


@app.get("/api/snapshots")
def list_snapshots() -> dict[str, Any]:
    initialize_default_dataset()
    root = state.root / "snapshots"
    snapshots = []
    if not root.is_dir():
        return {"snapshots": snapshots}
    for target in sorted(root.iterdir(), reverse=True):
        if not (target / versioning.MANIFEST_NAME).is_file():
            continue
        try:
            manifest = versioning.read_manifest(target)
        except (OSError, KeyError, ValueError, TypeError):
            log.warning("Ignoring an unreadable Cipher snapshot")
            continue
        if manifest.version_id != target.name or target.resolve().parent != root.resolve():
            continue
        info = read_json(target / "dataset.json")
        snapshots.append({
            "id": target.name, "created_at": manifest.created_at,
            "sources": info.get("source_paths", (manifest.notes or "").split(", ") if manifest.notes else []),
            "rows": manifest.total_rows, "validation_status": manifest_validation_status(manifest),
            "active": target.name == state.active_snapshot_id,
        })
    return {"snapshots": snapshots}


@app.post("/api/snapshots/{snapshot_id}/open")
def open_snapshot(snapshot_id: str) -> dict[str, Any]:
    known = {entry["id"] for entry in list_snapshots()["snapshots"]}
    if snapshot_id not in known:
        raise HTTPException(status_code=404, detail="Snapshot is not available in this workspace.")
    metadata = read_json(state.root / "snapshots" / snapshot_id / "dataset.json")
    try:
        restore_snapshot(snapshot_id, metadata)
    except (OSError, ValueError, KeyError) as exc:
        raise HTTPException(status_code=409, detail="The snapshot could not be opened.") from exc
    state.conversation_id = None
    persist_workspace()
    return dataset_response()


@app.get("/api/workspace/tree")
def get_workspace_tree() -> dict[str, Any]:
    """Scan the workspace directory and return structured file nodes with status glyphs."""
    initialize_default_dataset()

    groups = []
    for label, prefix, directory in (
        ("Sample datasets", "data/sample_datasets", SAMPLE_DIR),
        ("Uploads", "data/raw", state.root / "uploads"),
    ):
        files = []
        if directory.is_dir():
            for target in sorted(directory.iterdir()):
                path = f"{prefix}/{target.name}"
                if not target.is_file() or target.suffix.lower() not in SUPPORTED_FILES:
                    continue
                active = path in state.source_paths
                size = target.stat().st_size
                files.append({"name": target.name, "path": path, "type": "file",
                              "status": "teal" if active else "neutral", "is_active": active,
                              "extension": target.suffix.lower(), "size": size,
                              "size_formatted": format_size(size)})
        groups.append({"name": label, "path": prefix, "type": "directory",
                       "status": "neutral", "children": files})
    tree = [{"name": "Cipher", "path": ".", "type": "directory",
             "status": "neutral", "children": groups}]

    return {
        "workspace_root": ".",
        "active_file": state.active_file_path,
        "validation_status": state.validation_status,
        "tree": tree,
    }


@app.get("/api/workspace/file")
def get_workspace_file(path: str = Query(..., description="Repo-relative file path")) -> dict[str, Any]:
    """Read content of a workspace file for Canvas Source / Diff preview."""
    target_path = workspace_file(path)
    size = target_path.stat().st_size
    ext = target_path.suffix.lower()

    if size > 10 * 1024 * 1024:
        return {
            "path": path,
            "name": target_path.name,
            "extension": ext,
            "size": size,
            "size_formatted": format_size(size),
            "content": f"[File too large to preview in editor: {format_size(size)}]",
            "lines_count": 0,
            "is_tabular": ext in [".csv", ".tsv", ".parquet", ".xlsx"],
        }

    try:
        if ext in [".csv", ".tsv"]:
            content = target_path.read_text(encoding="utf-8", errors="replace")
            lines = content.splitlines()
            return {
                "path": path,
                "name": target_path.name,
                "extension": ext,
                "size": size,
                "size_formatted": format_size(size),
                "content": content[:100000],
                "lines_count": len(lines),
                "is_tabular": True,
            }
        elif ext in [".json", ".yml", ".yaml", ".md", ".py", ".txt", ".sql", ".toml"]:
            content = target_path.read_text(encoding="utf-8", errors="replace")
            lines = content.splitlines()
            return {
                "path": path,
                "name": target_path.name,
                "extension": ext,
                "size": size,
                "size_formatted": format_size(size),
                "content": content,
                "lines_count": len(lines),
                "is_tabular": False,
            }
        else:
            return {
                "path": path,
                "name": target_path.name,
                "extension": ext,
                "size": size,
                "size_formatted": format_size(size),
                "content": f"[Binary file: {target_path.name}]",
                "lines_count": 1,
                "is_tabular": ext in SUPPORTED_FILES,
            }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to read file: {exc}") from exc


@app.post("/api/workspace/load")
def load_workspace_dataset(payload: LoadWorkspaceRequest) -> dict[str, Any]:
    """Load a dataset from the workspace into active DuckDB Warehouse."""
    target = workspace_file(payload.path)
    try:
        prepared = prepare_dataset([(target.read_bytes(), target.name)])
        activate_dataset(prepared, [payload.path])
        persist_workspace()
    except (ValueError, OSError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return dataset_response()


@app.get("/api/pipeline/status")
def get_pipeline_status() -> dict[str, Any]:
    return state.latest_pipeline or {"ok": None, "verdict": "No validation run for this dataset."}


def validate_dataset(tables: dict[str, Any]) -> validate.ValidationReport:
    report = validate.ValidationReport()
    for name, table in tables.items():
        profile = table.profile
        empty = [col.name for col in profile.columns if col.missing_pct == 100]
        sparse = [col.name for col in profile.columns if 25 <= col.missing_pct < 100]
        checks = [
            ("nonempty", "error", 1, int(not profile.is_ready), "Table contains rows and columns"),
            ("complete_columns", "error", profile.n_cols,
             len(empty), f"Empty columns: {', '.join(empty)}" if empty else "Every column has observed values"),
            ("missing_values", "warn", profile.n_cols, len(sparse),
             f"At least 25% missing: {', '.join(sparse)}" if sparse else "No partially filled column is 25% missing"),

            ("duplicate_rows", "warn", profile.n_rows, profile.n_duplicate_rows, "Duplicate rows"),
            ("mixed_numbers", "warn", profile.n_cols, len(table.cleaning.preserved_mixed_numbers),
             "Mixed numeric columns kept as text: " + ", ".join(table.cleaning.preserved_mixed_numbers)
             if table.cleaning.preserved_mixed_numbers else "No mixed numeric columns needed preservation"),
        ]
        for rule_id, severity, checked, failures, detail in checks:
            report.results.append(validate.Result(
                validate.Rule(rule_id, rule_id, severity), name, checked, failures, detail,
            ))
    return report


@app.post("/api/pipeline/run")
def run_pipeline(payload: PipelineRunRequest) -> dict[str, Any]:
    initialize_default_dataset()
    paths = list(state.source_paths)
    if not paths:
        raise HTTPException(status_code=409, detail="Open a dataset before running the pipeline.")
    if payload.stop_after not in {None, "clean", "validate", "snapshot", "dictionary", "monitor"}:
        raise HTTPException(status_code=400, detail="Unknown pipeline stage.")
    run_id = uuid4().hex
    outcome: dict[str, Any] = {"run_id": run_id, "sources": paths, "version_id": None,
                               "active_snapshot_id": state.active_snapshot_id, "stages": []}
    try:
        targets = [workspace_file(path) for path in paths]
        prepared = prepare_dataset([(target.read_bytes(), target.name) for target in targets])
        wh, _, tables, _ = prepared
        outcome["stages"].append({"name": "clean", "ok": True})
        if payload.stop_after == "clean":
            wh.close()
            outcome.update(ok=True, verdict="Cleaning complete. Validation has not run.")
        else:
            report = validate_dataset(tables)
            validation = validate.to_payload(report)
            outcome["stages"].append({"name": "validate", "ok": report.ok})
            if payload.stop_after != "validate" and (report.ok or payload.force):
                snapshot_id = f"{versioning.new_version_id()}-{run_id[:8]}"
                staging = state.root / "staging" / run_id
                snapshots = state.root / "snapshots"
                try:
                    target, manifest = versioning.write_snapshot(
                        {name: table.df for name, table in tables.items()},
                        source_dir=Path(paths[0]).parent, versions_dir=staging,
                        validation={**validation, "forced": not report.ok}, version_id=snapshot_id,
                        notes=", ".join(paths),
                    )
                    snapshots.mkdir(parents=True, exist_ok=True)
                    target.rename(snapshots / snapshot_id)
                finally:
                    shutil.rmtree(staging, ignore_errors=True)
                previous = state.warehouse.manifest if state.active_snapshot_id else None
                wh.manifest = manifest
                activate_dataset(prepared, paths, snapshot_id, preferred_table=state.active_table_name)
                outcome.update(version_id=snapshot_id, active_snapshot_id=snapshot_id)
                outcome["stages"].append({"name": "snapshot", "ok": True})
                if payload.stop_after != "snapshot":
                    outcome["dictionary"] = state.dictionary
                    outcome["stages"].append({"name": "dictionary", "ok": True})
                if payload.stop_after in {None, "monitor"}:
                    outcome["changes"] = [asdict(change) for change in versioning.diff(previous, manifest)] if previous else []
                    outcome["stages"].append({"name": "monitor", "ok": True})
            else:
                wh.close()
            state.validation = validation
            state.validation_status = ("warning" if report.warnings else "passed") if report.ok else "failed"
            outcome.update(ok=report.ok, verdict=report.verdict(), validation=validation)
    except (HTTPException, ValueError) as exc:
        detail = exc.detail if isinstance(exc, HTTPException) else str(exc)
        outcome.update(ok=False, verdict=f"Pipeline failed: {detail}")
    except Exception:
        log.exception("Pipeline run %s failed", run_id)
        outcome.update(ok=False, verdict="Pipeline failed while processing the selected files.")
    state.latest_pipeline = outcome
    if outcome["version_id"]:
        write_json(state.root / "snapshots" / outcome["version_id"] / "dataset.json", dataset_metadata())
    persist_workspace()
    return outcome


@app.get("/api/pipeline/validation")
def get_validation_report() -> dict[str, Any]:
    return state.validation or {"ok": None, "verdict": "Validation has not run.", "results": []}


@app.get("/api/pipeline/dictionary")
def get_data_dictionary() -> dict[str, Any]:
    initialize_default_dataset()
    return state.dictionary


@app.put("/api/table/active")
def update_active_table(payload: SelectTableRequest) -> dict[str, Any]:
    initialize_default_dataset()
    if state.warehouse is None or payload.table_name not in state.warehouse.table_catalogs:
        raise HTTPException(status_code=404, detail="Table is not available in the active dataset.")
    if payload.table_name != state.active_table_name:
        select_active_table(payload.table_name)
        persist_workspace()
    return dataset_response()


@app.get("/api/table/data")
def get_table_data(
    table_name: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=500),
    sort_col: str | None = None,
    sort_dir: str = Query("asc", pattern="^(asc|desc)$"),
    search: str = Query("", max_length=200),
) -> dict[str, Any]:
    """Browse the selected table with literal search and stable pagination."""
    initialize_default_dataset()
    wh = state.warehouse
    table = table_name or state.active_table_name
    if wh is None or table not in wh.tables:
        raise HTTPException(status_code=404, detail="Table is not available in the active dataset.")

    qualified = warehouse._ident(table)
    description = wh.sql(f"DESCRIBE SELECT * FROM {qualified}")
    dtypes = dict(zip(description["column_name"], description["column_type"]))
    columns = list(dtypes)
    if sort_col is not None and sort_col not in dtypes:
        raise HTTPException(status_code=422, detail="Sort column does not exist.")
    roles = {
        field["name"]: field["role"] for field in state.dictionary.get("fields", [])
        if field["table"] == table
    }
    term = search.strip()
    where = ""
    params = {}
    if term:
        terms = [f"contains(lower(CAST({warehouse._ident(col)} AS VARCHAR)), lower($term))" for col in columns]
        where = " WHERE " + " OR ".join(terms)
        params["term"] = term

    total = int(wh.scalar(f"SELECT count(*) FROM {qualified}{where}", **params))
    total_pages = max(1, (total + page_size - 1) // page_size)
    page = min(page, total_pages)
    ordered = list(columns)
    order = " ORDER BY ALL"
    if sort_col:
        ordered.remove(sort_col)
        ordered.insert(0, sort_col)
        order = " ORDER BY " + ", ".join(
            f"{warehouse._ident(col)} {sort_dir.upper() if col == sort_col else 'ASC'} NULLS LAST"
            for col in ordered
        )
    frame = wh.sql(
        f"SELECT * FROM {qualified}{where}{order} LIMIT $size OFFSET $offset",
        **params, size=page_size, offset=(page - 1) * page_size,
    )
    return {
        "table_name": table, "columns": columns, "column_types": dtypes, "column_roles": roles,
        "rows": json.loads(frame.to_json(orient="records", date_format="iso")),
        "total_rows": total, "page": page, "page_size": page_size, "total_pages": total_pages,
    }


@app.get("/api/prompts")
def get_prompts() -> dict[str, Any]:
    initialize_default_dataset()
    wh = state.warehouse
    prompts = get_starter_prompts(wh) if wh else []
    return {"prompts": prompts}


@app.post("/api/upload")
def upload_files(files: list[UploadFile] = File(...)) -> dict[str, Any]:
    if not files or len(files) > 10:
        raise HTTPException(status_code=400, detail="Choose between 1 and 10 files.")
    sources = []
    uploads = state.root / "uploads"
    names = set()
    remaining = MAX_UPLOAD_BYTES
    for file in files:
        name = (file.filename or "").replace("\\", "/").rsplit("/", 1)[-1]
        if not name or Path(name).suffix.lower() not in SUPPORTED_FILES or ":" in name:
            raise HTTPException(status_code=400, detail="Choose a CSV, TSV, or XLSX file.")
        content = file.file.read(remaining + 1)
        remaining -= len(content)
        if remaining < 0:
            raise HTTPException(status_code=413, detail="Uploads must total 50 MB or less.")
        if name.casefold() in names or (uploads / name).exists():
            name = f"{Path(name).stem}-{uuid4().hex[:8]}{Path(name).suffix}"
        names.add(name.casefold())
        sources.append((content, name))
    try:
        prepared = prepare_dataset(sources)
    except (ValueError, OSError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if any(not t.profile.is_ready for t in prepared[2].values()):
        prepared[0].close()
        raise HTTPException(status_code=400, detail="Every uploaded file must contain data rows.")
    saved = []
    try:
        uploads.mkdir(parents=True, exist_ok=True)
        for content, name in sources:
            target = uploads / name
            with target.open("xb") as handle:
                saved.append(target)
                handle.write(content)
    except OSError:
        for target in saved:
            target.unlink(missing_ok=True)
        prepared[0].close()
        raise HTTPException(status_code=500, detail="Cipher could not save the uploaded files.")
    activate_dataset(prepared, [f"data/raw/{target.name}" for target in saved])
    persist_workspace()
    return dataset_response()


@app.post("/api/ask")
def ask_question(payload: AskRequest) -> dict[str, Any]:
    initialize_default_dataset()
    if not state.warehouse:
        raise HTTPException(status_code=500, detail="Analytics session not initialized.")

    q = payload.question.strip()
    if len(q) > 2000:
        raise HTTPException(status_code=422, detail="Keep the question under 2,000 characters.")
    if not q:
        raise HTTPException(status_code=400, detail="Empty question provided.")

    conversation_id = payload.conversation_id or state.conversation_id or uuid4().hex
    session = state.conversations.get(conversation_id)
    if session is None:
        history = [turn for turn in state.session_turns if turn["conversation_id"] == conversation_id]
        if (payload.conversation_id and not history) or any(
            turn.get("dataset_id") != state.dataset_id
            or (turn.get("table_name") or (turn.get("result") or {}).get("table_name") or state.active_table_name)
            != state.active_table_name for turn in history
        ):
            raise HTTPException(status_code=409, detail="Open the original dataset or start a new session.")
        try:
            session = Session(state.warehouse, _get_model(state.warehouse), state.active_snapshot_id)
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        last_plan = next((turn["result"]["plan"] for turn in reversed(history) if turn.get("result")), None)
        if last_plan:
            session.plan = plan.from_tool_input(last_plan)
        state.conversations[conversation_id] = session
    state.conversation_id = conversation_id
    state.session = session
    answer = session.ask(q)
    answer_id = uuid4().hex
    session_title_str = q[:1].upper() + q[1:56]

    if not answer.ok:
        refusal_msg = answer.refusal.message if getattr(answer, "refusal", None) else "Query could not be answered."
        suggs = list(answer.refusal.suggestions) if getattr(answer, "refusal", None) and answer.refusal.suggestions else []
        if not suggs and state.warehouse:
            suggs = get_starter_prompts(state.warehouse)
        session_turn = {
            "id": answer_id,
            "conversation_id": conversation_id,
            "dataset_id": state.dataset_id,
            "table_name": state.active_table_name,
            "suggestions": suggs[:4],
            "subject": session_title_str,
            "question": q,
            "time": datetime.now(timezone.utc).isoformat(),
            "summary": refusal_msg,
            "caption": "",
            "model": getattr(answer, "model", "DuckDB Engine"),
            "status": "needs-input",
            "result": None,
        }
        state.session_turns.append(session_turn)
        persist_workspace()
        return {
            "ok": False,
            "id": answer_id,
            "conversation_id": conversation_id,
            "question": q,
            "subject": session_title_str,
            "refusal": refusal_msg,
            "suggestions": suggs[:4],
        }

    # Format KPI tiles
    tiles = []
    for t in answer.tiles:
        tiles.append({
            "label": t.label,
            "value": str(t.value),
            "about": t.about or "",
            "note": t.note or "",
        })

    # Prepare Plotly figure spec
    figure_json = None
    if answer.figure is not None:
        raw_fig_json = json.loads(answer.figure.to_json())
        figure_json = apply_control_room_theme_to_figure(raw_fig_json)

    # Prepare data records
    records = []
    columns = []
    if answer.frame is not None and not answer.frame.empty:
        columns = list(answer.frame.columns)
        records = json.loads(answer.frame.head(50).to_json(orient="records", date_format="iso"))

    # Detect anomalies, narrative insights & drilldown recommendations
    anomalies = []
    narratives = []
    drilldowns = []
    follow_ups = []

    if answer.frame is not None and getattr(answer, "plan", None):
        metric_col = answer.plan.metrics[0] if answer.plan.metrics else None
        dim_col = answer.plan.by[0] if answer.plan.by else (answer.plan.grain if getattr(answer.plan, "grain", None) else None)

        if metric_col and metric_col in answer.frame.columns:
            detected = drilldown.detect_anomalies(answer.frame, metric_col, dim_col)
            anomalies = [
                {
                    "label": a.label,
                    "formatted_value": a.formatted_value,
                    "pct_from_median": a.pct_from_median,
                    "z_score": round(a.z_score, 1),
                    "direction": a.direction,
                }
                for a in detected
            ]
            narratives = drilldown.generate_narrative_insights(answer.frame, answer.plan, state.warehouse)
            drilldowns = drilldown.get_drilldown_actions(answer.frame, answer.plan, state.warehouse)

        follow_ups = get_follow_up_suggestions(answer.plan, state.warehouse)

    # Summary plan representation for the IDE agent display
    plan_dict = answer.plan.to_dict() if getattr(answer, "plan", None) else {}
    metrics_str = ", ".join(plan_dict.get("metrics", [])) if plan_dict.get("metrics") else "none"
    by_str = ", ".join(plan_dict.get("by", [])) if plan_dict.get("by") else "all"
    date_from, date_to = plan_dict.get("date_from"), plan_dict.get("date_to")
    date_range = f"{date_from or 'start'} to {date_to or 'present'}" if date_from or date_to else "All dates"
    filters = [f"{field}: {', '.join(values)}" for field, values in plan_dict.get("where", {}).items()]
    plan_summary = " · ".join([f"Metrics: {metrics_str}", f"Grouped by: {by_str}", date_range, *filters])

    result_payload = {
        "ok": True,
        "id": answer_id,
        "conversation_id": conversation_id,
        "dataset_name": state.active_dataset_name,
        "table_name": state.active_table_name,
        "result_rows": len(answer.frame) if answer.frame is not None else 0,
        "exports": ["csv", "markdown", "html", "json"] if answer.frame is not None else ["markdown", "html", "json"],
        "question": q,
        "subject": session_title_str,
        "summary": answer.summary,
        "caption": answer.caption,
        "tiles": tiles,
        "figure": figure_json,
        "primary_chart": figure_json,
        "takeaways": narratives[:3],
        "columns": columns,
        "records": records,
        "plan": plan_dict,
        "plan_summary": plan_summary,
        "model": getattr(answer, "model", "DuckDB Engine"),
        "snapshot_id": state.active_snapshot_id,
        "withheld": getattr(answer, "withheld", None),
        "anomalies": anomalies,
        "narratives": narratives,
        "drilldowns": drilldowns,
        "follow_ups": follow_ups,
    }

    session_turn = {
        "id": answer_id,
        "conversation_id": conversation_id,
        "dataset_id": state.dataset_id,
        "table_name": state.active_table_name,
        "subject": session_title_str,
        "question": q,
        "time": datetime.now(timezone.utc).isoformat(),
        "summary": answer.summary or (answer.refusal.message if answer.refusal else "Query completed."),
        "caption": answer.caption,
        "model": getattr(answer, "model", "DuckDB Engine"),
        "status": "ready" if answer.ok else "needs-input",
        "result": result_payload,
    }
    dataset_name = state.active_dataset_name
    with M.catalog_context(session.wh.catalog):
        write_file(answer_file(answer_id, "md"), export.generate_markdown_report(answer, session.wh, dataset_name).encode("utf-8"))
        write_file(answer_file(answer_id, "html"), export.generate_html_report(answer, session.wh, dataset_name).encode("utf-8"))
    if answer.frame is not None:
        write_file(answer_file(answer_id, "csv"), export.export_dataframe_to_csv(answer.frame))
    write_json(answer_file(answer_id, "json"), {
        key: result_payload[key] for key in (
            "question", "dataset_name", "table_name", "snapshot_id", "model",
            "plan", "summary", "tiles", "columns", "result_rows",
        )
    } | {"records": json.loads(answer.frame.to_json(orient="records", date_format="iso", double_precision=15))
         if answer.frame is not None else []})
    state.session_turns.append(session_turn)
    persist_workspace()

    return result_payload


@app.post("/api/sessions/new")
def new_session() -> dict[str, bool]:
    state.session = None
    state.conversation_id = None
    persist_workspace()
    return {"ok": True}


@app.post("/api/reset")
def reset_session() -> dict[str, bool]:
    previous = state.session_turns
    state.session = None
    state.conversation_id = None
    state.conversations.clear()
    state.session_turns = []
    persist_workspace()
    for turn in previous:
        remove_answer_files(turn["id"])
    return {"ok": True}


def download_answer(answer_id: str | None, extension: str, media_type: str) -> Response:
    available = [turn["id"] for turn in state.session_turns if turn.get("result")]
    if answer_id is None and available:
        answer_id = available[-1]
    if answer_id is None or answer_id not in available:
        raise HTTPException(status_code=404, detail="No completed answer to export.")
    path = answer_file(answer_id, extension)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="This export is unavailable.")
    return Response(path.read_bytes(), media_type=media_type, headers={
        "Content-Disposition": f'attachment; filename="cipher-{answer_id[:8]}.{extension}"',
    })


@app.get("/api/export/markdown", response_class=PlainTextResponse)
def export_markdown(answer_id: str | None = None) -> Response:
    return download_answer(answer_id, "md", "text/markdown")


@app.get("/api/export/html", response_class=HTMLResponse)
def export_html(answer_id: str | None = None) -> Response:
    return download_answer(answer_id, "html", "text/html")


@app.get("/api/export/csv")
def export_csv(answer_id: str | None = None) -> Response:
    return download_answer(answer_id, "csv", "text/csv")


@app.get("/api/export/json")
def export_json(answer_id: str | None = None) -> Response:
    return download_answer(answer_id, "json", "application/json")


@app.get("/", include_in_schema=False)
def index() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html")


@app.get("/{filename}", include_in_schema=False)
def frontend_asset(filename: str) -> FileResponse:
    if filename == "plotly.min.js":
        return FileResponse(Path(plotly.__file__).resolve().parent / "package_data" / filename)
    if filename not in {"app.js", "style.css", "config.js", "index.html"}:
        raise HTTPException(status_code=404, detail="File not found.")
    return FileResponse(WEB_DIR / filename)
