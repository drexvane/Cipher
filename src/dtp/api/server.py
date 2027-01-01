"""FastAPI Backend for Cipher IDE Control Room & Agent Web Experience.

Directly bridges the analytical core (Warehouse, Ingest, Schema Discovery, Catalog,
Agent Session, Pipeline Stages, Validation Rules, and Export) to the desktop IDE.
"""

from __future__ import annotations

import asyncio
import base64
import io
import binascii
import hashlib
import html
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
import re
from tempfile import mkdtemp
from threading import Lock as ThreadLock
from time import time_ns
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal
from xml.etree import ElementTree

import pandas as pd
from anyio import Lock, to_thread
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, Response
import plotly
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from .. import (
    drilldown,
    export,
    ingest,
    metrics as M,
    pipeline_profiles,
    validate,
    versioning,
    warehouse,
)
from ..agent import Session, client, plan
from . import account_auth, studio_runtime, web_search, workspace_folders
from .storage import read_json, write_file, write_json
from ..agent.prompts import get_follow_up_suggestions, get_starter_prompts

REPO_ROOT = Path(sys._MEIPASS) if getattr(sys, "frozen", False) else Path(__file__).resolve().parents[3]
WEB_DIR = REPO_ROOT / "cipher-ui"
STUDIO_DIR = REPO_ROOT / "studio"
SAMPLE_DIR = REPO_ROOT / "data" / "sample_datasets"
SAMPLE_DATASET_PATH = SAMPLE_DIR / "cybersecurity_threat_logs.csv"
SUPPORTED_FILES = {".csv", ".tsv", ".xlsx"}
WORKSPACE_TEXT = {".txt", ".md", ".json", ".yml", ".yaml", ".toml", ".py", ".sql", ".log"}
WORKSPACE_MEDIA = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg",
                   ".jpeg": "image/jpeg", ".webp": "image/webp"}
WORKSPACE_DOCUMENTS = WORKSPACE_TEXT | WORKSPACE_MEDIA.keys() | {".docx"}
FOLDER_TEXT = {".ini", ".cfg", ".js", ".ts", ".jsx", ".tsx", ".css", ".html", ".ipynb"}
DOCUMENT_LIMIT = 10 * 1024 * 1024
MAX_UPLOAD_BYTES = 50 * 1024 * 1024
PIPELINE_HISTORY_LIMIT = 25
PROFILE_ROW_LIMIT = 20_000
PROFILE_COLUMN_LIMIT = 24
COOKIE = "cipher_workspace"
TOKEN_WINDOW_LIMIT = 100_000
TOKEN_WINDOW_MS = 5 * 60 * 60 * 1000
log = logging.getLogger(__name__)

app = FastAPI(title="Cipher Analytics API", version="1.1.0")
app.include_router(account_auth.router)


@dataclass
class Workspace:
    root: Path
    working_folder: Path | None = None
    folder_dataset: str | None = None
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
    source_join: dict[str, Any] | None = None
    pipeline_runs: list[dict[str, Any]] = field(default_factory=list)
    conversation_id: str | None = None
    session_turns: list[dict[str, Any]] = field(default_factory=list)
    chat_metadata: dict[str, dict[str, Any]] = field(default_factory=dict)
    restored: bool = False
    recovery_message: str | None = None
    dataset_id: str | None = None
    preferences: dict[str, str] = field(default_factory=dict)
    saved_dataset: dict[str, Any] = field(default_factory=dict)
    jobs: dict[str, Any] = field(default_factory=dict)
    import_settings: dict[str, dict] = field(default_factory=dict)
    source_options: dict[str, dict] = field(default_factory=dict)
    analyses: dict[str, Any] = field(default_factory=dict)
    conversations: dict[str, Session] = field(default_factory=dict)

    def __post_init__(self) -> None:
        stored = read_json(self.root / "workspace.json")
        if stored.get("version") == 1:
            self.saved_dataset = stored.get("dataset") or {}
            self.session_turns = stored.get("turns") or []
            self.chat_metadata = stored.get("chats") or {}
            self.preferences = stored.get("preferences") or {}
            self.analyses = stored.get("analyses") or {}
            self.import_settings = stored.get("import_settings") or {}
            runs = stored.get("pipeline_runs")
            if isinstance(runs, list):
                self.pipeline_runs = [
                    run for run in runs[:PIPELINE_HISTORY_LIMIT]
                    if isinstance(run, dict) and isinstance(run.get("id"), str)
                ]
            self.conversation_id = stored.get("conversation_id")


_current: ContextVar[Workspace] = ContextVar("cipher_workspace")
_workspaces: dict[str, Workspace] = {}


@dataclass
class TokenWindow:
    path: Path
    lock: Lock = field(default_factory=Lock)
    pending: dict[str, int] | None = None


_token_windows: dict[Path, TokenWindow] = {}
_current_token_window: ContextVar[TokenWindow] = ContextVar("cipher_token_window")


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
    try:
        managed = account_auth.configured_auth()
    except ValueError:
        return JSONResponse({"detail": "Cipher account sign-in is misconfigured."}, status_code=503)
    path = request.url.path
    if managed:
        if (str(request.base_url).rstrip("/") != managed.origin or
                request.client is None or request.client.host != "127.0.0.1"):
            return JSONResponse({"detail": "Cipher requires its configured local address."}, status_code=403)
        request.state.account_auth = managed
    if managed and path.startswith("/api/auth/"):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response
    if managed:
        if not path.startswith("/api/"):
            return await call_next(request)
        try:
            session = await managed.session(request)
        except HTTPException as exc:
            return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)
        if session is None:
            return JSONResponse({"detail": "Sign in to open your workspace."}, status_code=401)
        request.state.username = account_auth.account_details(session.user)["name"]
        workspace_id = managed.workspace_id(session)
        new_cookie = False
    elif users_json:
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
        request.state.username = username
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
    quota_request = (
        path == "/api/token-quota"
        or (request.method == "POST" and (path == "/api/ask" or re.fullmatch(r"/api/sessions/[^/]+/retry", path)))
    )
    token = _current.set(workspace)
    try:
        if request.url.path.startswith("/api/jobs/") and request.method in {"GET", "DELETE"}:
            response = await call_next(request)
        else:
            async with workspace.lock:
                if quota_request:
                    # Keep the window outside the replaceable workspace backup and independent of local cookies.
                    scope = workspace_id if managed or users_json else "local"
                    path_to_quota = workspace.root.parent.resolve() / "token-windows" / f"{scope}.json"
                    window = _token_windows.get(path_to_quota)
                    if window is None:
                        window = _token_windows[path_to_quota] = TokenWindow(path_to_quota)
                    window_token = _current_token_window.set(window)
                    try:
                        async with window.lock:
                            response = await call_next(request)
                    finally:
                        _current_token_window.reset(window_token)
                else:
                    response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        if new_cookie:
            response.set_cookie(COOKIE, workspace_id, httponly=True, samesite="strict",
                                secure=request.url.scheme == "https", max_age=365 * 86400)
        return response
    finally:
        _current.reset(token)


def working_folder_target(path: str) -> Path:
    if state.working_folder is None:
        raise HTTPException(404, "Open a working folder first.")
    try:
        return workspace_folders.resolve_folder_path(state.working_folder, path)
    except (OSError, ValueError):
        raise HTTPException(404, "File or folder is unavailable in the working folder.") from None


def workspace_file(path: str) -> Path:
    if path.startswith("folder/"):
        target = working_folder_target(path)
        if target.is_file():
            return target
        raise HTTPException(404, "Workspace file not found.")
    prefixes = {"data/raw/": (state.root / "uploads", SUPPORTED_FILES),
                "data/sample_datasets/": (SAMPLE_DIR, SUPPORTED_FILES),
                "documents/": (state.root / "documents", WORKSPACE_DOCUMENTS)}
    normalized = path.replace("\\", "/")
    for prefix, (root, extensions) in prefixes.items():
        if normalized.startswith(prefix):
            filename = normalized.removeprefix(prefix)
            target = root / filename
            if filename and "/" not in filename and target.resolve().parent == root.resolve():
                if target.is_file() and target.suffix.lower() in extensions:
                    return target
    raise HTTPException(status_code=404, detail="Workspace file not found.")


DATASET_FIELDS = (
    "active_dataset_name", "active_table_name", "active_file_path", "active_snapshot_id",
    "validation_status", "row_count", "col_count", "quality_score", "profile_summary",
    "candidate_joins", "latest_pipeline", "validation", "dictionary", "source_paths", "dataset_id", "source_options",
    "source_join",
)


def dataset_metadata() -> dict[str, Any]:
    return {name: getattr(state, name) for name in DATASET_FIELDS}


def persist_workspace() -> None:
    if state.restored:
        state.saved_dataset = dataset_metadata()
    write_json(state.root / "workspace.json", {
        "version": 1, "dataset": state.saved_dataset, "turns": state.session_turns, "chats": state.chat_metadata,
        "preferences": state.preferences, "conversation_id": state.conversation_id, "analyses": state.analyses,
        "import_settings": state.import_settings,
        "pipeline_runs": state.pipeline_runs,
    })


def answer_file(answer_id: str, extension: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{32}", answer_id):
        raise HTTPException(404, "Answer not found.")
    return state.root / "answers" / f"{answer_id}.{extension}"


def remove_answer_files(answer_id: str) -> None:
    for extension in ("csv", "md", "html", "json"):
        answer_file(answer_id, extension).unlink(missing_ok=True)


def _get_model(wh: warehouse.Warehouse | None = None):
    cat = getattr(wh, "catalog", None) if wh else None
    return client.select_model(catalog=cat)


def local_chat_port() -> int:
    from urllib.parse import urlsplit

    host = os.environ.get("OLLAMA_HOST") or "http://127.0.0.1:11434"
    endpoint = urlsplit(host if "://" in host else f"http://{host}")
    if (endpoint.scheme != "http" or endpoint.hostname not in {"127.0.0.1", "localhost"}
            or endpoint.username or endpoint.path not in {"", "/"} or endpoint.query or endpoint.fragment):
        raise ValueError("Use a loopback Ollama host.")
    return endpoint.port or 11434


def valid_local_chat_model(name: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/:-]{0,199}", name)) and "cloud" not in name.lower()


def _get_chat_model(wh: warehouse.Warehouse):
    selected = state.preferences.get("chat_model")
    if selected and valid_local_chat_model(selected):
        try:
            return client.OllamaModel(model=selected, host=f"http://127.0.0.1:{local_chat_port()}", catalog=wh.catalog)
        except ValueError as exc:
            raise RuntimeError(str(exc)) from exc
    return _get_model(wh)


def prepare_dataset(sources: list[tuple[bytes, str]], options: dict[str, dict] | None = None):
    if len(sources) == 1:
        content, filename = sources[0]
        result = ingest.ingest_tabular(content, filename, **(options or {}).get(filename, {}))
        return result.warehouse, result.table_name, {result.table_name: result}, []
    result = ingest.ingest_multiple_tabular(sources, options=options)
    return result.warehouse, result.primary_table, result.results, result.candidate_joins


def activate_dataset(prepared, paths: list[str], snapshot_id: str | None = None,
                     preferred_table: str | None = None, options: dict[str, dict] | None = None,
                     source_join: dict[str, Any] | None = None) -> None:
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
    state.folder_dataset = None
    state.source_join = source_join
    state.source_options = options or {}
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
    root = state.root / "snapshots"
    target = root / snapshot_id
    if target.resolve().parent != root.resolve():
        raise ValueError("Invalid snapshot ID.")
    manifest = versioning.read_manifest(target)
    if any((target / table.file).resolve().parent != target.resolve() for table in manifest.tables):
        raise ValueError("Invalid snapshot table path.")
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
    state.source_join = None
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
                options = saved.get("source_options", {})
                activate_dataset(prepare_dataset([(p.read_bytes(), p.name) for p in targets], options),
                                 saved["source_paths"], preferred_table=saved.get("active_table_name"),
                                 options=options, source_join=saved.get("source_join"))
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
class QuestionAttachment(BaseModel):
    name: str = Field(min_length=1, max_length=240)
    text: str = Field(max_length=3000)


class AskRequest(BaseModel):
    question: str
    conversation_id: str | None = None
    plan: dict[str, Any] | None = None
    reference_chats: list[str] = Field(default_factory=list, max_length=5)
    reference_files: list[QuestionAttachment] = Field(default_factory=list, max_length=10)
    dataset_names: list[str] = Field(default_factory=list, max_length=10)
    web_search: bool = False
    dataset_selection_changed: bool = False


class LoadWorkspaceRequest(BaseModel):
    path: str


class SelectTableRequest(BaseModel):
    table_name: str


class PreferencesRequest(BaseModel):
    theme: str | None = None
    display_name: str | None = Field(default=None, max_length=80)


class ChatModelRequest(BaseModel):
    model: str | None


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


@app.get("/api/chat-models")
def chat_models() -> dict[str, Any]:
    from http.client import HTTPConnection, HTTPException as HTTPClientError

    result: dict[str, Any] = {"selected": state.preferences.get("chat_model"), "models": [], "connected": False}
    try:
        connection = HTTPConnection("127.0.0.1", local_chat_port(), timeout=2)
        try:
            connection.request("GET", "/api/tags")
            response = connection.getresponse()
            if response.status != 200:
                return result
            models = json.loads(response.read(1_048_576))["models"]
            result["models"] = sorted({item["name"] for item in models if valid_local_chat_model(item["name"])})
            result["connected"] = True
        finally:
            connection.close()
    except (OSError, ValueError, KeyError, TypeError, HTTPClientError):
        pass
    return result


@app.put("/api/chat-models")
def update_chat_model(payload: ChatModelRequest) -> dict[str, Any]:
    if payload.model is not None and not valid_local_chat_model(payload.model):
        raise HTTPException(422, "Choose a valid local Ollama model.")
    previous = dict(state.preferences)
    if payload.model is None:
        state.preferences.pop("chat_model", None)
    else:
        state.preferences["chat_model"] = payload.model
    try:
        persist_workspace()
    except OSError:
        state.preferences = previous
        raise
    if previous.get("chat_model") != payload.model:
        state.conversations.clear()
    return {"selected": payload.model}


@app.get("/api/token-quota")
def token_quota() -> dict[str, Any]:
    window = _current_token_window.get()
    try:
        flush_token_usage(window)
        try:
            saved = json.loads(window.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            saved = {"used": 0, "reset_at": None}
        if not isinstance(saved, dict):
            raise ValueError("Invalid token window.")
        used, reset_at = saved.get("used"), saved.get("reset_at")
        if (type(used) is not int or used < 0
                or (reset_at is None and used != 0)
                or (reset_at is not None and (type(reset_at) is not int or reset_at <= 0))):
            raise ValueError("Invalid token window.")
    except (OSError, ValueError) as exc:
        log.warning("Could not read the chat token window", exc_info=True)
        raise HTTPException(503, "Token usage is temporarily unavailable.") from exc
    server_now = token_clock_ms()
    if reset_at is not None and server_now >= reset_at:
        used, reset_at = 0, None
    return {"used": used, "limit": TOKEN_WINDOW_LIMIT, "reset_at": reset_at,
            "server_now": server_now, "exhausted": used >= TOKEN_WINDOW_LIMIT}


def token_clock_ms() -> int:
    return time_ns() // 1_000_000


def flush_token_usage(window: TokenWindow) -> None:
    if window.pending is not None:
        write_json(window.path, window.pending)
        window.pending = None


def record_chat_usage(window: TokenWindow, quota: dict[str, Any], count: int) -> None:
    if count <= 0:
        return
    server_now = token_clock_ms()
    if quota["reset_at"] is None or server_now >= quota["reset_at"]:
        quota["used"] = 0
        quota["reset_at"] = server_now + TOKEN_WINDOW_MS
    quota["used"] += count
    window.pending = {"used": quota["used"], "reset_at": quota["reset_at"]}
    try:
        flush_token_usage(window)
    except OSError:
        # The provider may catch callback exceptions. Retain the debit and retry outside the call.
        log.warning("Could not save chat token usage; will retry", exc_info=True)


@app.get("/api/sessions")
def get_sessions() -> dict[str, Any]:
    """Return the current process's agent activity as a compact session list."""
    initialize_default_dataset()
    saved_analyses: dict[str, list[dict[str, str]]] = {}
    for item in state.analyses.values():
        if answer_id := item.get("answer_id"):
            saved_analyses.setdefault(answer_id, []).append({"id": item["id"], "name": item["name"]})
    sessions = []
    for turn in state.session_turns:
        public = {key: value for key, value in turn.items() if key != "retry_context"}
        public["saved_analyses"] = saved_analyses.get(turn["id"], [])
        sessions.append(public)
    return {"sessions": sessions, "chats": state.chat_metadata}


def chat_key(turn: dict[str, Any]) -> str:
    return turn.get("conversation_id") or turn["id"]


def chat_turns(chat_id: str) -> list[dict[str, Any]]:
    return [turn for turn in state.session_turns if chat_key(turn) == chat_id]


class ChatUpdate(BaseModel):
    title: str | None = Field(default=None, max_length=120)
    project: str | None = Field(default=None, max_length=60)
    section: str | None = Field(default=None, max_length=60)
    pinned: bool | None = None
    unread: bool | None = None
    archived: bool | None = None


@app.patch("/api/chats/{chat_id}")
def update_chat(chat_id: str, payload: ChatUpdate) -> dict[str, Any]:
    if not chat_turns(chat_id):
        raise HTTPException(404, "Chat not found.")
    previous = state.chat_metadata
    updates = {key: value.strip() if isinstance(value, str) else value
               for key, value in payload.model_dump(exclude_none=True).items()}
    metadata = {**previous.get(chat_id, {}), **updates}
    state.chat_metadata = {**previous, chat_id: metadata}
    try:
        persist_workspace()
    except OSError:
        state.chat_metadata = previous
        raise
    return metadata


@app.post("/api/chats/{chat_id}/branch", status_code=201)
def branch_chat(chat_id: str) -> dict[str, str]:
    turns = chat_turns(chat_id)
    if not turns:
        raise HTTPException(404, "Chat not found.")
    branch_id = uuid4().hex
    original_turns = state.session_turns
    original_metadata = state.chat_metadata
    metadata = original_metadata.get(chat_id, {})
    title = metadata.get("title") or turns[0].get("subject") or "Chat"
    created = datetime.now(timezone.utc).isoformat()
    branch = []
    try:
        for turn in turns:
            answer_id = uuid4().hex
            result = turn.get("result")
            result = {**result, "id": answer_id, "conversation_id": branch_id} if result else None
            branch.append({**turn, "id": answer_id, "conversation_id": branch_id, "time": created, "result": result})
            if result:
                for extension in ("csv", "md", "html", "json"):
                    source = answer_file(turn["id"], extension)
                    if source.is_file():
                        write_file(answer_file(answer_id, extension), source.read_bytes())
        state.session_turns = [*original_turns, *branch]
        state.chat_metadata = {**original_metadata, branch_id: {
            "title": f"{title[:111]} (branch)", "project": metadata.get("project", ""),
            "section": metadata.get("section", ""),
        }}
        persist_workspace()
    except (OSError, ValueError, HTTPException):
        state.session_turns = original_turns
        state.chat_metadata = original_metadata
        for turn in branch:
            remove_answer_files(turn["id"])
        raise
    return {"id": branch_id, "turn_id": branch[-1]["id"]}


@app.delete("/api/chats/{chat_id}")
def delete_chat(chat_id: str) -> dict[str, Any]:
    turns = chat_turns(chat_id)
    if turns:
        remove_chat_turns(turns)
    return {"ok": True, "remaining": len(state.session_turns)}


def remove_chat_turns(turns: list[dict[str, Any]]) -> None:
    chat_id = chat_key(turns[0])
    ids = {turn["id"] for turn in turns}
    previous = state.session_turns, state.chat_metadata, state.conversation_id, state.session
    state.session_turns = [turn for turn in state.session_turns if turn["id"] not in ids]
    if not chat_turns(chat_id):
        state.chat_metadata = {key: value for key, value in state.chat_metadata.items() if key != chat_id}
        if state.conversation_id == chat_id:
            state.conversation_id = None
            state.session = None
    try:
        persist_workspace()
    except OSError:
        state.session_turns, state.chat_metadata, state.conversation_id, state.session = previous
        raise
    state.conversations.pop(chat_id, None)
    for answer_id in ids:
        remove_answer_files(answer_id)


@app.delete("/api/sessions/{session_id}")
def delete_session_endpoint(session_id: str) -> dict[str, Any]:
    """Delete a single session turn by ID."""
    turn = next((turn for turn in state.session_turns if turn["id"] == session_id), None)
    if turn is not None:
        remove_chat_turns([turn])
    return {"ok": True, "remaining": len(state.session_turns)}


class AnswerFeedback(BaseModel):
    rating: Literal["positive", "negative"] | None


@app.patch("/api/sessions/{session_id}/feedback")
def rate_answer(session_id: str, payload: AnswerFeedback) -> dict[str, str | None]:
    turn = next((turn for turn in state.session_turns if turn["id"] == session_id), None)
    if turn is None:
        raise HTTPException(404, "Answer not found.")
    previous = state.session_turns
    state.session_turns = [
        {**item, "feedback": payload.rating} if item is turn else item for item in previous
    ]
    try:
        persist_workspace()
    except OSError:
        state.session_turns = previous
        raise
    return {"rating": payload.rating}


@app.get("/api/preferences")
def get_preferences(request: Request) -> dict[str, str]:
    preferences = dict(state.preferences)
    username = getattr(request.state, "username", None)
    if username is None:
        username = getattr(request.app.state, "desktop_username", "")
    if username:
        preferences.setdefault("display_name", username)
    return preferences


@app.put("/api/preferences")
def set_preferences(payload: PreferencesRequest, request: Request) -> dict[str, str]:
    if payload.theme is None and payload.display_name is None:
        raise HTTPException(status_code=422, detail="Provide a theme or display name.")
    if payload.theme is not None:
        if payload.theme not in {"light", "dark", "system"}:
            raise HTTPException(status_code=422, detail="Choose light, dark, or system theme.")
        state.preferences["theme"] = payload.theme
    if payload.display_name is not None:
        display_name = " ".join(payload.display_name.split())
        if display_name:
            state.preferences["display_name"] = display_name
        else:
            state.preferences.pop("display_name", None)
    persist_workspace()
    return get_preferences(request)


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
        ("Documents", "documents", state.root / "documents"),
    ):
        files = []
        if directory.is_dir():
            for target in sorted(directory.iterdir()):
                path = f"{prefix}/{target.name}"
                extensions = WORKSPACE_DOCUMENTS if prefix == "documents" else SUPPORTED_FILES
                if (not target.is_file() or target.resolve().parent != directory.resolve()
                        or target.suffix.lower() not in extensions):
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
    folder = state.working_folder
    folder_name = (folder.name or folder.anchor) if folder else None
    if folder_name:
        tree.insert(0, {"name": folder_name, "path": "folder", "type": "directory"})

    return {
        "workspace_root": ".",
        "working_folder": folder_name,
        "folder_source": state.folder_dataset,
        "active_file": state.active_file_path,
        "validation_status": state.validation_status,
        "tree": tree,
    }


class FolderSelection(BaseModel):
    ticket: str = Field(min_length=32, max_length=64)


@app.post("/api/workspace/folder")
def select_working_folder(selection: FolderSelection):
    if os.environ.get("CIPHER_WORKSPACE_USERS"):
        raise HTTPException(403, "Open local folders in Cipher for Windows.")
    folder = workspace_folders.use_folder_grant(selection.ticket)
    if folder is None:
        raise HTTPException(403, "Choose the working folder using the Windows folder picker.")
    state.working_folder = folder
    state.folder_dataset = None
    return {"name": folder.name or folder.anchor}


@app.get("/api/workspace/folder/tree")
def get_working_folder_tree(path: str = "folder"):
    directory = working_folder_target(path)
    if not directory.is_dir():
        raise HTTPException(404, "Folder not found.")
    try:
        return {"children": workspace_folders.folder_nodes(state.working_folder, directory)}
    except OSError as exc:
        raise HTTPException(403, "Cipher could not read this folder.") from exc


@app.get("/api/workspace/folder/datasets")
def get_working_folder_datasets():
    root = working_folder_target("folder")
    paths = workspace_folders.datasets_in_folder(root, SUPPORTED_FILES)
    return {"datasets": [{"name": Path(path).name, "path": "folder/" + path,
                          "directory": Path(path).parent.as_posix()} for path in paths]}


@app.get("/api/workspace/context")
def workspace_context():
    """List selectable sources without opening their contents."""
    tree = get_workspace_tree()
    groups = next(node["children"] for node in tree["tree"] if node["path"] == ".")
    paths = [item["path"] for group in groups for item in group["children"]]
    text = WORKSPACE_TEXT | FOLDER_TEXT | {".docx"}
    if state.working_folder:
        root = working_folder_target("folder")
        paths.extend("folder/" + name for name in workspace_folders.datasets_in_folder(root, SUPPORTED_FILES | text))
    return {"files": [{"path": path, "name": Path(path).name,
                       "kind": "dataset" if Path(path).suffix.lower() in SUPPORTED_FILES else "file"}
                      for path in paths if Path(path).suffix.lower() in SUPPORTED_FILES | text]}


@app.post("/api/workspace/documents", status_code=201)
def add_workspace_documents(files: list[UploadFile] = File(...)):
    documents = state.root / "documents"
    documents.mkdir(parents=True, exist_ok=True)
    pending = {}
    remaining = MAX_UPLOAD_BYTES
    names = {path.name.casefold() for path in documents.iterdir()}
    for file in files:
        name = (file.filename or "").replace("\\", "/").rsplit("/", 1)[-1]
        if not member_allowed(f"documents/{name}"):
            raise HTTPException(422, "Choose a supported document, image, or source file.")
        data = file.file.read(DOCUMENT_LIMIT + 1)
        if len(data) > DOCUMENT_LIMIT:
            raise HTTPException(413, "Each document must be 10 MB or smaller.")
        remaining -= len(data)
        if remaining < 0:
            raise HTTPException(413, "Documents must total 50 MB or less per upload.")
        if name.casefold() in names:
            name = f"{Path(name).stem}-{uuid4().hex[:8]}{Path(name).suffix}"
        names.add(name.casefold())
        pending[name] = data
    for name, data in pending.items():
        (documents / name).write_bytes(data)
    return {"paths": [f"documents/{name}" for name in pending]}


@app.get("/api/workspace/document-content")
def workspace_document_content(path: str):
    target = workspace_file(path)
    media = WORKSPACE_MEDIA.get(target.suffix.lower())
    if not media or target.stat().st_size > DOCUMENT_LIMIT:
        raise HTTPException(404, "An inline preview is unavailable for this file.")
    return FileResponse(target, media_type=media, headers={"X-Content-Type-Options": "nosniff"})


def docx_text(target: Path) -> str:
    with ZipFile(target) as archive, archive.open("word/document.xml") as document:
        markup = document.read(DOCUMENT_LIMIT + 1)
    if len(markup) > DOCUMENT_LIMIT or b"<!DOCTYPE" in markup:
        raise ValueError("The Word document is too large or uses unsupported XML.")
    root = ElementTree.fromstring(markup)
    namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    return "\n".join("".join(t.text or "" for t in p.findall(".//w:t", namespace))
                     for p in root.findall(".//w:p", namespace))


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
        elif ext in WORKSPACE_TEXT or ext == ".docx" or (
            path.startswith("folder/") and (ext in FOLDER_TEXT or target_path.name in {"Dockerfile", "Makefile"})
        ):
            try:
                content = docx_text(target_path) if ext == ".docx" else target_path.read_text(encoding="utf-8", errors="replace")
            except (BadZipFile, KeyError, ValueError, ElementTree.ParseError) as exc:
                raise HTTPException(422, "This Word document could not be opened.") from exc
            lines = content.splitlines()
            return {
                "path": path,
                "name": target_path.name,
                "extension": ext,
                "size": size,
                "size_formatted": format_size(size),
                "content": content[:200000],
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
                "media_type": WORKSPACE_MEDIA.get(ext),
            }
    except HTTPException:
        raise
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"Failed to read file: {exc}") from exc


@app.post("/api/workspace/load")
def load_workspace_dataset(payload: LoadWorkspaceRequest) -> dict[str, Any]:
    """Load a dataset from the workspace into active DuckDB Warehouse."""
    target = workspace_file(payload.path)
    if target.suffix.lower() not in SUPPORTED_FILES:
        raise HTTPException(422, "Choose a CSV, TSV, or XLSX dataset.")
    try:
        if payload.path.startswith("folder/"):
            return load_folder_dataset(payload.path, target)
        options = {target.name: state.import_settings[target.name]} if target.name in state.import_settings else {}
        prepared = prepare_dataset([(target.read_bytes(), target.name)], options)
        activate_dataset(prepared, [payload.path], options=options)
        persist_workspace()
    except (ValueError, OSError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return dataset_response()


def load_folder_dataset(path: str, target: Path) -> dict[str, Any]:
    with target.open("rb") as handle:
        content = handle.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Datasets must be 50 MB or smaller.")
    if not member_allowed(f"uploads/{target.name}"):
        raise HTTPException(422, "This dataset filename cannot be imported.")
    uploads = state.root / "uploads"
    fingerprint = hashlib.sha256(content).hexdigest()[:16]
    name = target.name
    cached = uploads / name

    def matches_copy(file: Path) -> bool:
        return (file.is_file() and not workspace_folders.linked(file)
                and file.stat().st_size == len(content) and file.read_bytes() == content)

    if cached.exists() and not matches_copy(cached):
        name = f"{target.stem[:210]}-{fingerprint}{target.suffix}"
        cached = uploads / name
    if cached.exists():
        if not matches_copy(cached):
            raise HTTPException(409, "An imported copy already uses this filename.")
        prepared = prepare_dataset([(content, target.name)])
        activate_dataset(prepared, [f"data/raw/{name}"])
        persist_workspace()
    else:
        prepared = prepare_dataset([(content, target.name)])
        save_import([(content, name)], prepared=prepared)
    state.folder_dataset = path
    return dataset_response()


@app.get("/api/pipeline/status")
def get_pipeline_status() -> dict[str, Any]:
    return state.latest_pipeline or {"ok": None, "verdict": "No validation run for this dataset."}


def pipeline_record(outcome: dict[str, Any], created_at: str | None = None) -> dict[str, Any]:
    return {
        "id": outcome["run_id"],
        "created_at": outcome.get("created_at") or created_at,
        "sources": outcome.get("sources", []),
        "join": outcome.get("join"),
        "snapshot_id": outcome.get("version_id"),
        "stages": outcome.get("stages", []),
        "ok": outcome.get("ok"),
        "verdict": outcome.get("verdict", ""),
        "validation_counts": (outcome.get("validation") or {}).get("counts", {}),
        "changes": outcome.get("changes", []),
    }


@app.get("/api/pipeline/workbench")
def pipeline_workbench() -> dict[str, Any]:
    snapshots = list_snapshots()["snapshots"]
    snapshot_ids = {snapshot["id"] for snapshot in snapshots}
    runs = {run["id"]: run for run in state.pipeline_runs}
    # Workspaces created before run history stored successful runs with their snapshots.
    for snapshot in snapshots[:PIPELINE_HISTORY_LIMIT]:
        metadata = read_json(state.root / "snapshots" / snapshot["id"] / "dataset.json")
        prior = metadata.get("latest_pipeline") or {}
        if prior.get("run_id") and prior["run_id"] not in runs:
            runs[prior["run_id"]] = pipeline_record(prior, snapshot["created_at"])
    latest = state.latest_pipeline or {}
    if latest.get("run_id") and latest["run_id"] not in runs:
        runs[latest["run_id"]] = pipeline_record(latest)
    ordered = sorted(runs.values(), key=lambda run: str(run.get("created_at") or ""), reverse=True)
    return {
        "dataset": state.active_dataset_name,
        "table": state.active_table_name if state.warehouse else None,
        "tables": list(state.warehouse.tables) if state.warehouse else [],
        "sources": state.source_paths,
        "join": state.source_join,
        "snapshot_id": state.active_snapshot_id,
        "runs": [
            {**run, "snapshot_available": run.get("snapshot_id") in snapshot_ids}
            for run in ordered[:PIPELINE_HISTORY_LIMIT]
        ],
    }


class StudioRequest(BaseModel):
    view: str
    use_active: bool = False


@app.get("/api/studio")
def studio_status() -> dict[str, Any]:
    available = studio_runtime.enabled()
    return {
        "available": available,
        "ready": available and studio_runtime.python_for(STUDIO_DIR) is not None,
        "views": [
            {"id": key, "name": name, "description": description}
            for key, (name, _, description) in studio_runtime.VIEWS.items()
        ],
    }


class StudioRunRequest(BaseModel):
    view: Literal["pipelines", "explore", "data", "sql"]
    use_active: bool = False
    charts: bool = False
    question: str = Field(min_length=1, max_length=4000)
    model: str = Field(min_length=1, max_length=128)
    provider: Literal["Ollama", "OpenAI", "NVIDIA"] = "Ollama"
    key: str | None = Field(default=None, max_length=512)


def studio_input(view: str, use_active: bool):
    if use_active:
        initialize_default_dataset()
        if state.warehouse is None:
            raise HTTPException(409, "Select a dataset in Datasets first.")
        table = warehouse._ident(state.active_table_name)
        return state.active_table_name, state.warehouse.sql(f"SELECT * FROM {table}"), None
    return studio_runtime.sample_input(STUDIO_DIR, view)


@app.get("/api/studio/input")
def preview_studio_input(view: Literal["pipelines", "explore", "data", "sql"], use_active: bool = False):
    name, frame, database = studio_input(view, use_active)
    return {"name": name, "rows": len(frame), "columns": list(frame.columns),
            "fields": [{"name": str(col), "type": str(frame[col].dtype), "missing": int(frame[col].isna().sum())} for col in frame],
            "missing": int(frame.isna().sum().sum()), "tables": studio_runtime.database_tables(database) if database else ["active_table"],
            "preview": json.loads(frame.head(8).to_json(orient="split", index=False, date_format="iso"))}


@app.post("/api/jobs/studio", status_code=202)
async def native_studio_run(payload: StudioRunRequest):
    if not studio_runtime.enabled():
        raise HTTPException(403, "Agent runs require a local Cipher desktop workspace.")
    interpreter = studio_runtime.python_for(STUDIO_DIR)
    if not interpreter:
        raise HTTPException(409, "Run Install-Studio.ps1 from the Cipher folder to install the agents.")
    if not payload.question.strip() or not payload.model.strip():
        raise HTTPException(422, "Enter a model name and a question.")
    key_variable = {"OpenAI": "OPENAI_API_KEY", "NVIDIA": "NVIDIA_API_KEY"}.get(payload.provider)
    if key_variable and not (payload.key or os.environ.get(key_variable)):
        raise HTTPException(422, f"Enter a {payload.provider} API key.")
    _, frame, database = studio_input(payload.view, payload.use_active)
    root = state.root
    def prepare(job):
        return studio_runtime.run_native(STUDIO_DIR, interpreter, root, frame, database, payload.model_dump(), job)
    return start_job(prepare, lambda job, result: result)


@app.post("/api/studio/open")
def start_studio(payload: StudioRequest) -> dict[str, str]:
    if not studio_runtime.enabled():
        raise HTTPException(403, "Cipher Studio runs in a local desktop workspace.")
    if payload.view not in studio_runtime.VIEWS:
        raise HTTPException(404, "Unknown Cipher Studio view.")
    if studio_runtime.python_for(STUDIO_DIR) is None:
        raise HTTPException(409, "Run Install-Studio.ps1 from the Cipher folder first.")
    try:
        if payload.use_active:
            initialize_default_dataset()
            if state.warehouse is None:
                raise HTTPException(409, "Open a dataset before sharing an active table with Studio.")
            table = warehouse._ident(state.active_table_name)
            studio_runtime.publish_active_table(state.root, state.warehouse.sql(f"SELECT * FROM {table}"))
        theme = state.preferences.get("theme", "dark")
        url = studio_runtime.open_view(STUDIO_DIR, state.root, payload.view, dark=theme != "light")
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc
    except OSError as exc:
        log.exception("Could not prepare Cipher Studio")
        raise HTTPException(503, "Cipher could not prepare the Studio workspace.") from exc
    return {"url": url}


@app.get("/api/pipeline/profile")
def pipeline_profile(table_name: str | None = None, page: int = Query(1, ge=1)) -> dict[str, Any]:
    initialize_default_dataset()
    wh = state.warehouse
    table = table_name or state.active_table_name
    if wh is None or table not in wh.tables:
        raise HTTPException(404, "Table is not available in the active dataset.")
    manifest = wh.manifest.table(table)
    dtypes = manifest.dtypes
    pages = max(1, (len(dtypes) + PROFILE_COLUMN_LIMIT - 1) // PROFILE_COLUMN_LIMIT)
    page = min(page, pages)
    start = (page - 1) * PROFILE_COLUMN_LIMIT
    columns = list(dtypes)[start:start + PROFILE_COLUMN_LIMIT]
    projection = ", ".join(map(warehouse._ident, columns))
    frame = wh.sql(
        f"SELECT {projection} FROM {warehouse._ident(table)} LIMIT $limit",
        limit=PROFILE_ROW_LIMIT,
    ) if columns else pd.DataFrame()
    return {
        "table": table, "row_count": manifest.rows, "inspected_rows": len(frame),
        "page": page, "pages": pages, "columns": pipeline_profiles.summarize_columns(frame, dtypes),
    }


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
    return execute_pipeline(payload)


def execute_pipeline(payload: PipelineRunRequest, prepared=None, job=None) -> dict[str, Any]:
    initialize_default_dataset()
    paths = list(state.source_paths)
    if not paths:
        raise HTTPException(status_code=409, detail="Open a dataset before running the pipeline.")
    if payload.stop_after not in {None, "clean", "validate", "snapshot", "dictionary", "monitor"}:
        raise HTTPException(status_code=400, detail="Unknown pipeline stage.")
    run_id = job.id if job else uuid4().hex
    outcome: dict[str, Any] = {"run_id": run_id, "sources": paths, "version_id": None,
                               "created_at": datetime.now(timezone.utc).isoformat(), "join": state.source_join,
                               "active_snapshot_id": state.active_snapshot_id, "stages": []}
    try:
        options = state.source_options
        if prepared is None:
            targets = [workspace_file(path) for path in paths]
            prepared = prepare_dataset([(target.read_bytes(), target.name) for target in targets], options)
        if job:
            job.checkpoint("Validating columns")
        wh, _, tables, _ = prepared
        outcome["stages"].append({"name": "clean", "ok": True})
        if payload.stop_after == "clean":
            wh.close()
            outcome.update(ok=True, verdict="Cleaning complete. Validation has not run.")
        else:
            report = job.validation if job and job.validation is not None else validate_dataset(tables)
            validation = validate.to_payload(report)
            outcome["stages"].append({"name": "validate", "ok": report.ok})
            if payload.stop_after != "validate" and (report.ok or payload.force):
                if job:
                    job.checkpoint("Writing snapshot")
                snapshot_id = job.snapshot[1].version_id if job and job.snapshot else f"{versioning.new_version_id()}-{run_id[:8]}"
                staging = state.root / "staging" / run_id
                snapshots = state.root / "snapshots"
                try:
                    target, manifest = job.snapshot if job and job.snapshot else versioning.write_snapshot(
                        {name: table.df for name, table in tables.items()},
                        source_dir=Path(paths[0]).parent, versions_dir=staging,
                        validation={**validation, "forced": not report.ok}, version_id=snapshot_id,
                        notes=", ".join(paths),
                    )
                    snapshots.mkdir(parents=True, exist_ok=True)
                    if job:
                        job.checkpoint("Publishing snapshot", final=True)
                    target.rename(snapshots / snapshot_id)
                finally:
                    shutil.rmtree(staging, ignore_errors=True)
                previous = state.warehouse.manifest if state.active_snapshot_id else None
                wh.manifest = manifest
                activate_dataset(prepared, paths, snapshot_id, preferred_table=state.active_table_name,
                                 options=options, source_join=outcome["join"])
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
    except JobCancelled:
        raise
    except (HTTPException, ValueError) as exc:
        detail = exc.detail if isinstance(exc, HTTPException) else str(exc)
        outcome.update(ok=False, verdict=f"Pipeline failed: {detail}")
    except Exception:
        log.exception("Pipeline run %s failed", run_id)
        outcome.update(ok=False, verdict="Pipeline failed while processing the selected files.")
    state.latest_pipeline = outcome
    state.pipeline_runs.insert(0, pipeline_record(outcome))
    del state.pipeline_runs[PIPELINE_HISTORY_LIMIT:]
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
def upload_files(files: list[UploadFile] = File(...), options: str = Form("{}")) -> dict[str, Any]:
    sources, choices = read_import_files(files, options)
    return save_import(sources, choices)


def read_import_files(files, options: str):
    if not files or len(files) > 10:
        raise HTTPException(status_code=400, detail="Choose between 1 and 10 files.")
    sources = []
    try:
        choices = json.loads(options)
        if not isinstance(choices, dict) or any(
            not isinstance(config, dict) or set(config) - {"sheet_name", "column_types"}
            or not isinstance(config.get("column_types", {}), dict)
            or not all(isinstance(value, str) and value in {"text", "number", "date"} for value in config.get("column_types", {}).values())
            or not isinstance(config.get("sheet_name"), (str, type(None)))
            for config in choices.values()
        ):
            raise ValueError
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, "Invalid import choices.") from exc
    selected = {}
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
        original_name = name
        if name.casefold() in names or (uploads / name).exists():
            name = f"{Path(name).stem}-{uuid4().hex[:8]}{Path(name).suffix}"
        names.add(name.casefold())
        sources.append((content, name))
        if original_name in choices:
            selected[name] = choices[original_name]
    return sources, selected


def save_import(sources, options=None, prepared=None, source_join=None, existing_paths=()):
    uploads = state.root / "uploads"
    try:
        prepared = prepared or prepare_dataset(sources, options)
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
    state.import_settings.update(options or {})
    activate_dataset(prepared, [*existing_paths, *(f"data/raw/{target.name}" for target in saved)],
                     options=options, source_join=source_join)
    persist_workspace()
    return dataset_response()


class JobCancelled(Exception):
    pass


@dataclass
class WorkspaceJob:
    id: str = field(default_factory=lambda: uuid4().hex)
    status: str = "running"
    stage: str = "Queued"
    cancelled: bool = False
    committing: bool = False
    result: dict | None = None
    detail: str | None = None
    validation: validate.ValidationReport | None = None
    snapshot: tuple | None = None
    staging: Path | None = None
    lock: Any = field(default_factory=ThreadLock, repr=False)

    def checkpoint(self, stage: str, final: bool = False):
        with self.lock:
            if self.cancelled:
                raise JobCancelled
            self.stage = stage
            self.committing = final

    def payload(self):
        with self.lock:
            return {"id": self.id, "status": self.status, "stage": self.stage,
                    "can_cancel": self.status == "running" and not self.committing and not self.cancelled,
                    "result": self.result, "detail": self.detail}


_JOB_TASKS: set = set()


def start_job(prepare, commit):
    ws = _current.get()
    if any(job.status == "running" for job in ws.jobs.values()):
        raise HTTPException(409, "Wait for the current background job to finish.")
    if len(ws.jobs) >= 20:
        ws.jobs.pop(next(iter(ws.jobs)))
    job = WorkspaceJob()
    ws.jobs[job.id] = job

    async def process():
        prepared = None
        try:
            job.checkpoint("Reading and cleaning files")
            prepared = await to_thread.run_sync(lambda: prepare(job))
            job.checkpoint("Ready to update the workspace")
            async with ws.lock:
                job.checkpoint("Updating the workspace")
                job.result = await to_thread.run_sync(lambda: commit(job, prepared))
            job.status, job.stage = "completed", "Complete"
        except JobCancelled:
            job.status, job.stage = "cancelled", "Cancelled"
        except (HTTPException, ValueError, OSError) as exc:
            job.detail = str(exc.detail if isinstance(exc, HTTPException) else exc)
            job.status, job.stage = "failed", "Failed"
        except Exception:
            log.exception("Background workspace job failed")
            job.detail = "Cipher could not complete the job."
            job.status, job.stage = "failed", "Failed"
        finally:
            if job.staging:
                shutil.rmtree(job.staging, ignore_errors=True)
            if isinstance(prepared, tuple) and prepared and prepared[0] is not ws.warehouse:
                try:
                    prepared[0].close()
                except Exception:
                    log.exception("Unable to release background warehouse")

    task = asyncio.create_task(process())
    _JOB_TASKS.add(task)
    task.add_done_callback(_JOB_TASKS.discard)
    return job.payload()


@app.post("/api/jobs/import", status_code=202)
async def background_import(files: list[UploadFile] = File(default=[]), options: str = Form("{}"),
                            existing: list[str] = Form(default=[])):
    existing = list(dict.fromkeys(existing))
    if not 1 <= len(files) + len(existing) <= 10:
        raise HTTPException(400, "Choose between 1 and 10 datasets.")

    def read_sources():
        sources, choices = read_import_files(files, options) if files else ([], {})
        remaining = MAX_UPLOAD_BYTES - sum(len(content) for content, _ in sources)
        reusable = []
        for path in existing:
            if not path.startswith(("data/raw/", "data/sample_datasets/")):
                raise HTTPException(422, "Choose a sample or uploaded dataset.")
            target = workspace_file(path)
            with target.open("rb") as handle:
                content = handle.read(remaining + 1)
            remaining -= len(content)
            if remaining < 0:
                raise HTTPException(413, "Datasets must total 50 MB or less.")
            reusable.append((content, target.name))
            if target.name in state.import_settings:
                choices[target.name] = state.import_settings[target.name]
        return sources, reusable, choices

    sources, reusable, choices = await to_thread.run_sync(read_sources)

    def commit(job, prepared):
        job.checkpoint("Saving imported files", final=True)
        return save_import(sources, choices, prepared, existing_paths=existing)

    return start_job(lambda _: prepare_dataset(reusable + sources, choices), commit)


@app.post("/api/jobs/pipeline", status_code=202)
async def background_pipeline(payload: PipelineRunRequest):
    await to_thread.run_sync(initialize_default_dataset)
    if not state.source_paths:
        raise HTTPException(409, "Open a dataset before running the pipeline.")
    if payload.stop_after not in {None, "clean", "validate", "snapshot", "dictionary", "monitor"}:
        raise HTTPException(400, "Unknown pipeline stage.")
    source_paths, dataset_id, options = list(state.source_paths), state.dataset_id, dict(state.source_options)

    def prepare(job):
        files = [workspace_file(path) for path in source_paths]
        bundle = prepare_dataset([(target.read_bytes(), target.name) for target in files], options)
        try:
            if payload.stop_after != "clean":
                job.checkpoint("Validating columns")
                job.validation = validate_dataset(bundle[2])
                if payload.stop_after != "validate" and (job.validation.ok or payload.force):
                    job.checkpoint("Writing snapshot")
                    job.staging = state.root / "staging" / job.id
                    job.snapshot = versioning.write_snapshot(
                        {name: table.df for name, table in bundle[2].items()},
                        source_dir=Path(source_paths[0]).parent, versions_dir=job.staging,
                        validation={**validate.to_payload(job.validation), "forced": not job.validation.ok},
                        version_id=f"{versioning.new_version_id()}-{job.id[:8]}", notes=", ".join(source_paths),
                    )
            return bundle
        except Exception:
            bundle[0].close()
            raise

    def commit(job, prepared):
        if state.dataset_id != dataset_id:
            raise HTTPException(409, "The active dataset changed. Start validation again.")
        return execute_pipeline(payload, prepared, job)

    return start_job(prepare, commit)


def find_job(job_id: str):
    job = state.jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "Job not found.")
    return job


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str):
    return find_job(job_id).payload()


@app.delete("/api/jobs/{job_id}")
def cancel_job(job_id: str):
    job = find_job(job_id)
    with job.lock:
        if job.status == "running":
            if job.committing:
                raise HTTPException(409, "The job is already committing its result.")
            job.cancelled = True
    return job.payload()


@app.post("/api/import/preview")
def preview_import(file: UploadFile = File(...), options: str = Form("{}")):
    sources, choices = read_import_files([file], options)
    content, filename = sources[0]
    try:
        sheets = []
        if filename.lower().endswith(".xlsx"):
            with pd.ExcelFile(io.BytesIO(content)) as book:
                sheets = book.sheet_names
        example = ingest.ingest_tabular(content, filename, **choices.get(filename, {}))
        try:
            return {"sheets": sheets, "rows": example.profile.n_rows, "columns": list(example.df.columns),
                    "warnings": example.warnings,
                    "before": json.loads(example.raw_preview.to_json(orient="records", date_format="iso")),
                    "after": json.loads(example.df.head(8).to_json(orient="records", date_format="iso"))}
        finally:
            example.warehouse.close()
    except (ValueError, OSError) as exc:
        raise HTTPException(422, str(exc)) from exc


def explain_answer(wh, answer) -> dict[str, Any]:
    query = answer.plan
    if query is None or query.kind != "aggregate":
        return {"notes": ["The funnel combines access-log and order counts. Row accounting is not comparable across these sources."]}
    catalog = wh.catalog
    table = warehouse._ident(catalog.name)
    filters, params = query.filters().clauses(catalog)
    predicate = " WHERE " + " AND ".join(filters) if filters else ""
    columns = set(wh.manifest.table(catalog.name).dtypes)
    inputs = {key: key.split("_", 1)[1] for key in query.metrics
              if key.startswith(("sum_", "avg_", "min_", "max_", "distinct_")) and key.split("_", 1)[1] in columns}
    counts = ["count(*)"] + [f"count({warehouse._ident(column)})" for column in inputs.values()]
    counts = wh.sql(f"SELECT {', '.join(counts)} FROM {table}{predicate}", **params).iloc[0]
    total = wh.manifest.table(catalog.name).rows
    matched = int(counts.iloc[0])
    nulls = {key: matched - int(counts.iloc[i]) for i, key in enumerate(inputs, 1)}
    represented = int(answer.frame["n_lines"].sum()) if "n_lines" in answer.frame else None
    notes = [f"{matched:,} of {total:,} source rows matched. {total - matched:,} were outside the filters."]
    if represented is not None and represented < matched:
        notes.append(f"The returned groups represent {represented:,} matched rows. The group threshold or row limit excluded {matched - represented:,}.")
    if query.limit:
        notes.append(f"The query can return at most {query.limit} result rows. Headline totals use all matching rows.")
    if answer.figure and answer.figure.data and answer.chart in {"bar", "scatter"}:
        points = answer.figure.data[0].x
        visible = len(points) if points is not None else 0
        if visible < len(answer.frame):
            notes.append(f"The chart shows {visible:,} of {len(answer.frame):,} result rows. Use the result export for all returned rows.")
    for key, count in nulls.items():
        if count:
            notes.append(f"{catalog.metrics[key].label} ignores {count:,} missing input values.")
    return {"source_rows": total, "matched_rows": matched, "filtered_rows": total - matched,
            "represented_rows": represented, "missing_inputs": nulls, "limit": query.limit, "notes": notes}


class JoinRequest(BaseModel):
    left: str
    right: str
    left_key: str
    right_key: str
    kind: str = "left"


def join_source(payload: JoinRequest):
    initialize_default_dataset()
    wh = state.warehouse
    if not wh or payload.left not in wh.tables or payload.right not in wh.tables or payload.left == payload.right:
        raise HTTPException(422, "Choose two different tables from this workspace.")
    if payload.kind not in ("left", "inner"):
        raise HTTPException(422, "Choose left or inner join.")
    for table, key in ((payload.left, payload.left_key), (payload.right, payload.right_key)):
        if key not in wh.manifest.table(table).dtypes:
            raise HTTPException(422, f'Column "{key}" is unavailable.')
    return wh, *(warehouse._ident(v) for v in (payload.left, payload.right, payload.left_key, payload.right_key))


@app.post("/api/joins/preview")
def preview_join(payload: JoinRequest):
    wh, left, right, lk, rk = join_source(payload)
    # Match exact text representations. Never let implicit numeric casts merge 001 and 1.
    sql = f"""
        WITH a AS (SELECT CAST({lk} AS VARCHAR) AS k, COUNT(*) AS n FROM {left} GROUP BY 1),
             b AS (SELECT CAST({rk} AS VARCHAR) AS k, COUNT(*) AS n FROM {right} GROUP BY 1)
        SELECT coalesce(sum(a.n),0) AS left_rows, coalesce(sum(b.n),0) AS right_rows,
               coalesce(sum(a.n) FILTER (WHERE b.n IS NULL),0) AS unmatched_left,
               coalesce(sum(b.n) FILTER (WHERE a.n IS NULL),0) AS unmatched_right,
               count(*) FILTER (WHERE a.n > 1) AS duplicate_left_keys,
               count(*) FILTER (WHERE b.n > 1) AS duplicate_right_keys,
               count(*) FILTER (WHERE a.n > 1 AND b.n > 1) AS many_to_many_keys,
               coalesce(sum(a.n * b.n),0) AS inner_rows
        FROM a FULL OUTER JOIN b ON a.k = b.k
    """
    stats = {k: int(v) for k, v in wh.sql(sql).iloc[0].items()}
    stats["output_rows"] = stats["inner_rows"] + (stats["unmatched_left"] if payload.kind == "left" else 0)
    stats["left_rows_repeated"] = stats["output_rows"] > stats["left_rows"] - (
        stats["unmatched_left"] if payload.kind == "inner" else 0)
    return stats


@app.post("/api/joins/apply")
def apply_join(payload: JoinRequest):
    stats = preview_join(payload)
    if not 0 < stats["output_rows"] <= 250_000:
        raise HTTPException(422, "Join must produce between 1 and 250,000 rows.")
    wh, left, right, lk, rk = join_source(payload)
    frame = wh.sql(f"SELECT * FROM {left} a {payload.kind.upper()} JOIN {right} b "
                   f"ON CAST(a.{lk} AS VARCHAR) = CAST(b.{rk} AS VARCHAR)")
    name = f"joined-{uuid4().hex[:8]}.csv"
    content = frame.to_csv(index=False).encode("utf-8")
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "The resulting dataset exceeds 50 MB.")
    sources = state.profile_summary.get("sources_by_table", {})
    lineage = {**payload.model_dump(), "rows": len(frame),
               "sources": [sources[table] for table in (payload.left, payload.right) if table in sources]}
    return save_import([(content, name)], source_join=lineage)


def member_allowed(name: str) -> bool:
    parts = name.split("/")
    if any(not part or part.endswith((".", " ")) or any(c in part for c in '<>:"\\|?*\x00')
           or re.match(r"^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)", part, re.I)
           for part in parts):
        return False
    if name == "workspace.json":
        return True
    if len(parts) == 2 and parts[0] == "uploads":
        return Path(parts[1]).suffix.lower() in SUPPORTED_FILES
    if len(parts) == 2 and parts[0] == "documents":
        return Path(parts[1]).suffix.lower() in WORKSPACE_DOCUMENTS
    if len(parts) == 2 and parts[0] == "answers":
        return bool(re.fullmatch(r"[a-f0-9]{32}\.(csv|md|html|json)", parts[1]))
    return (len(parts) == 3 and parts[0] == "snapshots"
            and bool(re.fullmatch(r"\d{8}T\d{6}(?:-[a-f0-9]{8})?", parts[1]))
            and (parts[2] in {"manifest.json", "dataset.json"} or parts[2].endswith(".parquet")))


def workspace_inventory():
    root = state.root
    for group in ("uploads", "snapshots", "answers", "documents"):
        base = root / group
        if not base.is_dir():
            continue
        for entry in sorted(base.iterdir()):
            if entry.resolve().parent != base.resolve():
                continue
            files = ([entry] if entry.is_file() else sorted(entry.iterdir()) if group == "snapshots" and entry.is_dir() else [])
            valid = [p for p in files if p.is_file() and p.resolve().parent == p.parent.resolve()
                     and member_allowed(p.relative_to(root).as_posix())]
            if valid:
                yield group, entry, valid


@app.get("/api/workspace/storage")
def storage_usage():
    initialize_default_dataset()
    items = []
    for group, path, files in workspace_inventory():
        dependencies = []
        if group == "snapshots":
            dependencies += [item["name"] for item in state.analyses.values()
                             if item["baseline"].get("snapshot_id") == path.name]
        if group == "uploads":
            reference = f"data/raw/{path.name}"
            dependencies += [item["name"] for item in state.analyses.values() if reference in item["sources"]]
        active = (group == "snapshots" and path.name == state.active_snapshot_id) or (
            group == "uploads" and f"data/raw/{path.name}" in state.source_paths)
        items.append({"group": group, "name": path.name, "bytes": sum(p.stat().st_size for p in files),
                      "active": bool(active), "dependencies": dependencies})
    return {"items": items, "bytes": sum(item["bytes"] for item in items)}


@app.delete("/api/workspace/storage/{group}/{name}")
def delete_storage_item(group: str, name: str):
    item = next((item for item in storage_usage()["items"] if item["group"] == group and item["name"] == name), None)
    if item is None:
        raise HTTPException(404, "Workspace item not found.")
    if item["active"] or item["dependencies"]:
        raise HTTPException(409, "This item is in use by the active dataset or a saved analysis.")
    path = state.root / group / name
    if group == "snapshots":
        if path.resolve().parent != (state.root / group).resolve():
            raise HTTPException(404, "Snapshot not found.")
        shutil.rmtree(path)
    else:
        path.unlink()
        if group == "uploads":
            state.import_settings.pop(path.name, None)
            persist_workspace()
        if group == "answers":
            extension = path.suffix.removeprefix(".")
            format_name = "markdown" if extension == "md" else extension
            for turn in state.session_turns:
                if turn["id"] == path.stem and turn.get("result"):
                    result = turn["result"]
                    result["exports"] = [f for f in result.get("exports", ["csv", "markdown", "html"])
                                         if f != format_name]
            persist_workspace()
    return {"ok": True}


BACKUP_LIMIT = 512 * 1024 * 1024


@app.get("/api/workspace/backup")
def backup_workspace():
    initialize_default_dataset()
    persist_workspace()
    root = state.root
    private = Path(mkdtemp(prefix="cipher-backup-", dir=root.parent))
    target = private / "Cipher-workspace.zip"
    files = [root / "workspace.json"] + [path for _, _, paths in workspace_inventory() for path in paths]
    if sum(path.stat().st_size for path in files) > BACKUP_LIMIT:
        shutil.rmtree(private)
        raise HTTPException(413, "Workspace is too large for a single backup.")
    try:
        with ZipFile(target, "w", ZIP_DEFLATED) as backup:
            for path in files:
                backup.write(path, path.relative_to(root).as_posix())
    except Exception:
        shutil.rmtree(private, ignore_errors=True)
        raise
    return FileResponse(target, filename=target.name, media_type="application/zip",
                        background=BackgroundTask(shutil.rmtree, private, ignore_errors=True))


@app.post("/api/workspace/restore")
def restore_workspace(backup: UploadFile = File(...)):
    ws = _current.get()
    if any(job.status == "running" for job in ws.jobs.values()):
        raise HTTPException(409, "Wait for the background job before restoring.")
    root = ws.root
    root.parent.mkdir(parents=True, exist_ok=True)
    staged = Path(mkdtemp(prefix="cipher-restore-", dir=root.parent))
    prior = staged / "previous"
    candidate = staged / "workspace"
    candidate.mkdir()
    try:
        with ZipFile(backup.file) as archive:
            members = archive.infolist()
            names = [member.filename.casefold() for member in members]
            if (len(members) > 10_000 or len(names) != len(set(names))
                or sum(member.file_size for member in members) > BACKUP_LIMIT
                or not all(member_allowed(member.filename) for member in members)):
                raise ValueError("The archive contains unsupported workspace files.")
            for member in members:
                target = candidate / member.filename
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(member) as source, target.open("xb") as dest:
                    shutil.copyfileobj(source, dest)
        journal = read_json(candidate / "workspace.json")
        if (journal.get("version") != 1 or not isinstance(journal.get("turns"), list)
            or not all(isinstance(journal.get(key, {}), dict)
                       for key in ("dataset", "preferences", "analyses", "import_settings", "chats"))
            or not isinstance(journal.get("pipeline_runs", []), list)
            or not all(isinstance(run, dict) and isinstance(run.get("id"), str)
                       for run in journal.get("pipeline_runs", []))
            or not all(isinstance(turn, dict) and isinstance(turn.get("id"), str)
                       and re.fullmatch(r"[0-9a-f]{32}", turn["id"]) for turn in journal["turns"])):
            raise ValueError("The archive is missing a supported workspace journal.")
        if root.exists():
            root.rename(prior)
        try:
            candidate.rename(root)
        except OSError:
            if prior.exists():
                prior.rename(root)
            raise
        fresh = Workspace(root)
        if ws.warehouse:
            ws.warehouse.close()
        ws.__dict__.update({k: v for k, v in fresh.__dict__.items() if k != "lock"})
    except (BadZipFile, ValueError, OSError, RuntimeError) as exc:
        raise HTTPException(400, "Could not restore a valid Cipher workspace backup.") from exc
    finally:
        if not prior.exists() or root.exists():
            shutil.rmtree(staged, ignore_errors=True)
    return {"ok": True}


@app.get("/api/analysis/catalog")
def analysis_catalog() -> dict[str, Any]:
    initialize_default_dataset()
    if not state.warehouse:
        raise HTTPException(409, "Open a dataset first.")
    cat = state.warehouse.catalog
    return {"table": state.active_table_name, "metrics": {k: v.label for k, v in cat.metrics.items()},
            "dimensions": {k: v.label for k, v in cat.dimensions.items()}}


class PinRequest(BaseModel):
    answer_id: str
    name: str = ""


class RefreshRequest(BaseModel):
    table_name: str


@app.get("/api/analyses")
def list_analyses():
    return {"analyses": list(state.analyses.values())}


@app.post("/api/analyses")
def pin_analysis(payload: PinRequest):
    result = next((turn["result"] for turn in state.session_turns
                   if turn["id"] == payload.answer_id and turn.get("result")), None)
    if result is None:
        raise HTTPException(404, "Completed answer not found.")
    baseline = read_json(answer_file(payload.answer_id, "json"))
    if not baseline or result["plan"].get("kind", "aggregate") != "aggregate":
        raise HTTPException(409, "Save a completed aggregate with an available JSON export.")
    item = {"id": uuid4().hex, "name": (payload.name.strip() or result["question"])[:120],
            "answer_id": payload.answer_id,
            "question": result["question"], "table": result["table_name"], "plan": result["plan"],
            "sources": result.get("sources", []), "baseline": baseline, "chart": result.get("figure")}
    state.analyses[item["id"]] = item
    persist_workspace()
    return {"id": item["id"], "name": item["name"]}


@app.delete("/api/analyses/{item_id}")
def unpin_analysis(item_id: str):
    if state.analyses.pop(item_id, None) is None:
        raise HTTPException(404, "Saved analysis not found.")
    persist_workspace()
    return {"ok": True}


@app.post("/api/analyses/{item_id}/refresh")
def refresh_analysis(item_id: str, payload: RefreshRequest | None = None):
    initialize_default_dataset()
    item = state.analyses.get(item_id)
    if item is None:
        raise HTTPException(404, "Saved analysis not found.")
    requested = payload.table_name if payload else item["table"]
    if state.active_table_name != requested:
        raise HTTPException(409, f'Choose the "{requested}" table before refreshing.')
    current = ask_question(AskRequest(question=item["question"], plan=item["plan"]))
    if not current["ok"]:
        return current
    baseline = item["baseline"]
    latest = read_json(answer_file(current["id"], "json"))
    keys = plan.from_tool_input(item["plan"]).dims()
    metrics = item["plan"].get("metrics", [])
    before = {tuple(row.get(k) for k in keys): row for row in baseline.get("records", [])}
    after = {tuple(row.get(k) for k in keys): row for row in latest.get("records", [])}
    changes = []
    for group in sorted(before.keys() | after.keys(), key=str):
        for metric in metrics:
            a, b = before.get(group, {}).get(metric), after.get(group, {}).get(metric)
            changes.append({"group": dict(zip(keys, group)), "metric": metric, "baseline": a, "current": b,
                            "change": b - a if isinstance(a, (float, int)) and isinstance(b, (float, int)) else None})
    return {"ok": True, "answer": current, "baseline_snapshot": baseline.get("snapshot_id"),
            "current_snapshot": current.get("snapshot_id"), "changes": changes}


def question_references(payload: AskRequest):
    attachments = [{"kind": "dataset", "name": name[:240]} for name in payload.dataset_names]
    references = []
    reference_plan = None
    for chat_id in dict.fromkeys(payload.reference_chats):
        turns = chat_turns(chat_id)
        if not turns:
            raise HTTPException(404, "An attached chat is no longer available.")
        title = state.chat_metadata.get(chat_id, {}).get("title") or turns[0].get("subject") or "Chat"
        attachments.append({"kind": "chat", "name": title})
        text = "\n\n".join(
            f"Question: {turn.get('question', '')[:500]}\nResult: {turn.get('summary', '')[:700]}"
            for turn in turns[-3:]
        )
        references.append({"name": title, "text": text[:2400]})
        if reference_plan is None:
            previous = next((
                (turn.get("result") or {}).get("plan") for turn in reversed(turns)
                if turn.get("dataset_id") == state.dataset_id and turn.get("table_name") == state.active_table_name
                and (turn.get("result") or {}).get("plan")
            ), None)
            if previous:
                reference_plan = plan.from_tool_input(previous)
    for attachment in payload.reference_files:
        attachments.append({"kind": "file", "name": attachment.name})
        references.append({"name": attachment.name, "text": attachment.text})
    remaining = 12000
    for reference in references:
        reference["text"] = reference["text"][:remaining]
        remaining -= len(reference["text"])
    return attachments, [reference for reference in references if reference["text"]], reference_plan


def lookup_web_context(question: str) -> dict[str, Any]:
    # Only search the submitted question. Files, chat history and dataset rows stay out of the lookup.
    query = " ".join(question[:600].split()[:75])
    try:
        provider, sources = web_search.search(query)
    except web_search.SearchError as exc:
        return {"sources": [], "error": str(exc)}
    return {"provider": provider, "sources": sources}


@app.post("/api/ask")
def ask_question(payload: AskRequest) -> dict[str, Any]:
    return run_question(payload)


@app.post("/api/sessions/{session_id}/retry")
def retry_answer(session_id: str) -> dict[str, Any]:
    turn = next((turn for turn in state.session_turns if turn["id"] == session_id), None)
    if turn is None:
        raise HTTPException(404, "Answer not found.")
    initialize_default_dataset()
    result = turn.get("result") or {}
    sources = turn.get("run_sources") or result
    if (turn.get("dataset_id") != state.dataset_id
            or (turn.get("table_name") or result.get("table_name")) not in {None, state.active_table_name}
            or ("snapshot_id" in sources and sources["snapshot_id"] != state.active_snapshot_id)):
        raise HTTPException(409, "Open the dataset, table, and version used for this answer before retrying.")
    replay = turn.get("retry_context")
    if replay is None:
        if any(item["kind"] != "dataset" for item in turn.get("attachments", [])):
            raise HTTPException(409, "This older answer cannot replay its attachments. Attach them to a new message.")
        history = chat_turns(chat_key(turn))
        prior_plan = next(
            (item["result"]["plan"] for item in reversed(history[:history.index(turn)])
             if item.get("result") and item.get("dataset_id") == state.dataset_id
             and (item.get("table_name") or item["result"].get("table_name")) == state.active_table_name),
            None,
        )
        replay = {"prior_plan": prior_plan, "references": []}
    payload = AskRequest(question=turn["question"], conversation_id=chat_key(turn),
                         plan=replay.get("plan"), web_search=bool(turn.get("web")))
    return run_question(payload, retry_context=replay, attachments=turn.get("attachments") or [])


def record_question_turn(turn: dict[str, Any], session: Session) -> None:
    previous = state.session_turns, state.conversation_id, state.session
    state.session_turns = [*state.session_turns, turn]
    state.conversation_id, state.session = turn["conversation_id"], session
    try:
        persist_workspace()
    except OSError:
        state.session_turns, state.conversation_id, state.session = previous
        remove_answer_files(turn["id"])
        raise
    state.conversations[turn["conversation_id"]] = session


def run_question(payload: AskRequest, *, retry_context: dict[str, Any] | None = None,
                 attachments: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    q = payload.question.strip()
    if len(q) > 2000:
        raise HTTPException(status_code=422, detail="Keep the question under 2,000 characters.")
    if not q:
        raise HTTPException(status_code=400, detail="Empty question provided.")
    window = _current_token_window.get()
    quota = token_quota()
    if quota["exhausted"]:
        retry_after = max(1, (quota["reset_at"] - quota["server_now"] + 999) // 1000)
        raise HTTPException(429, "Token allowance reached. Try again when Token Core recharges.",
                            headers={"Retry-After": str(retry_after)})
    initialize_default_dataset()
    if not state.warehouse:
        raise HTTPException(status_code=500, detail="Analytics session not initialized.")

    if retry_context is None:
        attachments, references, reference_plan = question_references(payload)
    else:
        references = list(retry_context["references"])
        stored_plan = retry_context.get("reference_plan")
        reference_plan = plan.from_tool_input(stored_plan) if stored_plan else None
    conversation_id = (payload.conversation_id or state.conversation_id
                       if payload.plan is None or retry_context is not None else None)
    conversation_id = conversation_id or uuid4().hex
    session = state.conversations.get(conversation_id) if retry_context is None else None
    if session is None:
        history = [turn for turn in state.session_turns if turn["conversation_id"] == conversation_id]
        if retry_context is None and ((payload.conversation_id and not history) or any(
            turn.get("dataset_id") != state.dataset_id
            or (turn.get("table_name") or (turn.get("result") or {}).get("table_name") or state.active_table_name)
            != state.active_table_name for turn in history if turn.get("kind") != "web_search"
        )):
            raise HTTPException(status_code=409, detail="Open the original dataset or start a new session.")
        try:
            session = Session(state.warehouse, _get_chat_model(state.warehouse) if payload.plan is None else client.KeywordModel(), state.active_snapshot_id)
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        last_plan = (retry_context.get("prior_plan") if retry_context is not None else next(
            (turn["result"]["plan"] for turn in reversed(history) if turn.get("result")), None))
        if last_plan:
            session.plan = plan.from_tool_input(last_plan)
    if (payload.plan is None and client.provider_id() == "local"
            and isinstance(session.model, client.KeywordModel) and references):
        session.model = _get_model(state.warehouse)
        if isinstance(session.model, client.KeywordModel) and any(item["kind"] == "file" for item in attachments or []):
            raise HTTPException(503, "Start Ollama with a local chat model to use document excerpts, then resend.")
    run_metadata = {
        "run_sources": {
            "dataset_name": state.active_dataset_name, "table_name": state.active_table_name,
            "snapshot_id": state.active_snapshot_id, "sources": list(state.source_paths),
        },
        "dataset_selection_changed": payload.dataset_selection_changed and bool(payload.dataset_names),
        "retry_context": {
            "prior_plan": session.plan.to_dict() if session.plan is not None else None,
            "reference_plan": reference_plan.to_dict() if reference_plan is not None else None,
            "references": list(references), "plan": payload.plan,
        },
    }
    web = lookup_web_context(q) if payload.web_search else None
    if web:
        references.extend({"name": f"Web source: {source['title']}", "text": source["snippet"]}
                          for source in web["sources"] if source["snippet"])
    meter = client.token_recorder.set(lambda count: record_chat_usage(window, quota, count))
    try:
        answer = (session.ask(q, references=references, reference_plan=reference_plan) if payload.plan is None
                  else session.run_plan(q, payload.plan))
        if answer.ok and web and web["sources"]:
            try:
                context = web_search.summarize(q, web["sources"], session.model)
                if context:
                    web["context"] = context
            except Exception:
                # Keep the completed dataset answer and source links when summarization fails.
                log.warning("Web context summary failed", exc_info=True)
    finally:
        client.token_recorder.reset(meter)
        try:
            flush_token_usage(window)
        except OSError as exc:
            raise HTTPException(503, "Could not save token usage. Try again later.") from exc
    web_fields = {"web": web} if web is not None else {}
    answer_id = uuid4().hex
    session_title_str = q[:1].upper() + q[1:56]

    if not answer.ok:
        refusal_msg = answer.refusal.message if getattr(answer, "refusal", None) else "Query could not be answered."
        if "keyless stub" in refusal_msg:
            refusal_msg = (f"I couldn’t match that question to {state.active_dataset_name}. "
                           "Try specifying a column and value, or start a local Ollama model for more flexible questions.")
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
            "attachments": attachments,
            "time": datetime.now(timezone.utc).isoformat(),
            "summary": refusal_msg,
            "caption": "",
            "model": getattr(answer, "model", "DuckDB Engine"),
            "status": "needs-input",
            "result": None,
            **run_metadata,
            **web_fields,
        }
        record_question_turn(session_turn, session)
        return {
            "ok": False,
            "id": answer_id,
            "conversation_id": conversation_id,
            "question": q,
            "subject": session_title_str,
            "refusal": refusal_msg,
            "suggestions": suggs[:4],
            **web_fields,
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

    evidence = explain_answer(session.wh, answer)
    result_payload = {
        "ok": True,
        "id": answer_id,
        "conversation_id": conversation_id,
        "dataset_name": state.active_dataset_name,
        "table_name": state.active_table_name,
        "result_rows": len(answer.frame) if answer.frame is not None else 0,
        "evidence": evidence,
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
        "sources": state.source_paths,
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
        "attachments": attachments,
        "time": datetime.now(timezone.utc).isoformat(),
        "summary": answer.summary or (answer.refusal.message if answer.refusal else "Query completed."),
        "caption": answer.caption,
        "model": getattr(answer, "model", "DuckDB Engine"),
        "status": "ready" if answer.ok else "needs-input",
        "result": result_payload,
        **run_metadata,
        **web_fields,
    }
    dataset_name = state.active_dataset_name
    with M.catalog_context(session.wh.catalog):
        write_file(answer_file(answer_id, "md"), (export.generate_markdown_report(answer, session.wh, dataset_name) + "\n\n## Calculation details\n\n" + "\n".join(f"- {line}" for line in evidence["notes"])).encode("utf-8"))
        write_file(answer_file(answer_id, "html"), export.generate_html_report(answer, session.wh, dataset_name).replace("</body>", "<section><h2>Calculation details</h2><ul>" + "".join(f"<li>{html.escape(line)}</li>" for line in evidence["notes"]) + "</ul></section></body>").encode("utf-8"))
    if answer.frame is not None:
        write_file(answer_file(answer_id, "csv"), export.export_dataframe_to_csv(answer.frame))
    write_json(answer_file(answer_id, "json"), {
        key: result_payload[key] for key in (
            "question", "dataset_name", "table_name", "snapshot_id", "model",
            "plan", "summary", "tiles", "columns", "result_rows", "evidence",
        )
    } | {"records": json.loads(answer.frame.to_json(orient="records", date_format="iso", double_precision=15))
         if answer.frame is not None else []})
    record_question_turn(session_turn, session)

    return {**result_payload, **web_fields}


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
    state.chat_metadata = {}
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


@app.get("/api/export/data-bundle")
def export_data_bundle(answer_id: str) -> Response:
    csv_response = download_answer(answer_id, "csv", "text/csv")
    json_response = download_answer(answer_id, "json", "application/json")
    stream = io.BytesIO()
    with ZipFile(stream, "w", ZIP_DEFLATED) as bundle:
        bundle.writestr("result.csv", csv_response.body)
        bundle.writestr("calculation.json", json_response.body)
    return Response(stream.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="cipher-{answer_id[:8]}-data.zip"'})


@app.get("/", include_in_schema=False)
def index() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/{filename}", include_in_schema=False)
def frontend_asset(filename: str) -> FileResponse:
    if filename == "plotly.min.js":
        return FileResponse(Path(plotly.__file__).resolve().parent / "package_data" / filename)
    if filename in {"PublicSans-Variable-latin.woff2", "GeistMono-Variable.woff2"}:
        return FileResponse(WEB_DIR / filename, media_type="font/woff2")
    if filename in {"cipher-delimited.js", "cipher-match.mjs"}:
        return FileResponse(WEB_DIR / filename, media_type="application/javascript")
    if filename not in {"app.js", "style.css", "ocean-reflection.svg", "cipher-logo.svg", "config.js", "index.html"}:
        raise HTTPException(status_code=404, detail="File not found.")
    if filename == "index.html":
        return index()
    return FileResponse(WEB_DIR / filename)
