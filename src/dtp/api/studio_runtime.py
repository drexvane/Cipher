"""Lifecycle and data handoff for the separately installed Cipher Studio runtime."""

from __future__ import annotations

import atexit
from hashlib import sha256
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
from threading import Lock
from time import monotonic, sleep
from urllib.error import URLError
from urllib.request import urlopen
from uuid import uuid4

import pandas as pd


VIEWS = {
    "pipelines": ("Pipeline Studio", "", "Build visual workflows, compare lineage, edit steps, and rerun projects."),
    "explore": ("Data Explorer", "explore", "Explore distributions, correlations, missing values, and interactive reports."),
    "data": ("Data Analyst", "data", "Load, clean, reshape, and visualize spreadsheet data in a guided conversation."),
    "sql": ("SQL Analyst", "sql", "Ask questions over connected SQL data and inspect the generated query and results."),
}


def enabled() -> bool:
    return os.environ.get("CIPHER_ENABLE_STUDIO") == "1" and not os.environ.get("CIPHER_WORKSPACE_USERS")


def python_for(studio: Path) -> Path | None:
    configured = os.environ.get("CIPHER_STUDIO_PYTHON")
    if configured:
        interpreter = Path(configured)
        return interpreter if interpreter.is_absolute() and interpreter.is_file() else None
    local = os.environ.get("LOCALAPPDATA")
    if not local:
        return None
    runtime = Path(local) / "Cipher" / "studio-runtime"
    interpreter = runtime / "Scripts" / "python.exe"
    try:
        installed = (runtime / ".cipher-studio-ready").read_text(encoding="utf-8-sig").strip()
        expected = sha256((studio / "requirements.txt").read_bytes()).hexdigest()
    except OSError:
        return None
    return interpreter if installed == expected and interpreter.is_file() else None


def publish_active_table(workspace: Path, frame: pd.DataFrame) -> None:
    """Publish immutable files one at a time so readers see complete datasets."""
    inputs = workspace / "studio" / "inputs"
    inputs.mkdir(parents=True, exist_ok=True)
    token = uuid4().hex
    parquet, database = (inputs / f"{token}.{ext}" for ext in ("parquet", "sqlite"))
    try:
        frame.to_parquet(parquet, index=False)
        connection = sqlite3.connect(database)
        try:
            frame.to_sql("active_table", connection, index=False)
        finally:
            connection.close()
        parquet.replace(inputs / "active-table.parquet")
        database.replace(inputs / "active-table.sqlite")
    finally:
        parquet.unlink(missing_ok=True)
        database.unlink(missing_ok=True)


_workers: dict[Path, tuple[subprocess.Popen, int]] = {}
_worker_lock = Lock()


def _stop(process: subprocess.Popen) -> None:
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=3)


@atexit.register
def stop_all() -> None:
    with _worker_lock:
        for process, _ in _workers.values():
            _stop(process)
        _workers.clear()


def open_view(studio: Path, workspace: Path, view: str, *, dark: bool) -> str:
    interpreter = python_for(studio)
    if interpreter is None:
        raise RuntimeError("Run Install Studio from the Cipher bundle, then open Studio again.")
    _, route, _ = VIEWS[view]
    with _worker_lock:
        for root in [root for root, (worker, _) in _workers.items() if worker.poll() is not None]:
            del _workers[root]
        if workspace in _workers:
            _, port = _workers[workspace]
            return f"http://127.0.0.1:{port}/{route}"
        if len(_workers) >= 4:
            raise RuntimeError("Cipher has four Studio workspaces open. Restart Cipher to switch workspaces.")
        root = workspace / "studio"
        data = root / "data"
        data.mkdir(parents=True, exist_ok=True)
        for name in ("bike_model_specs.csv", "bike_sales_data.csv", "churn_data.csv", "dirty_dataset.csv", "northwind.db"):
            if not (data / name).exists():
                shutil.copyfile(studio / "data" / name, data / name)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        env = {
            **os.environ, "PYTHONPATH": str(studio), "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1",
            "CIPHER_STUDIO_PARENT_PID": str(os.getpid()),
        }
        java_dir = interpreter.parent.parent / "java"
        java = next(iter(sorted(java_dir.glob("jdk-17*/bin/java.exe"), reverse=True)), None)
        if java and java.is_file():
            env["JAVA_HOME"] = str(java.parent.parent)
        command = [
            str(interpreter), "-m", "cipher_studio.run", "run", str(studio / "cipher_studio" / "entry.py"),
            "--server.address=127.0.0.1", f"--server.port={port}", "--server.headless=true",
            "--browser.gatherUsageStats=false", "--theme.primaryColor=#0075bc",
            f"--theme.base={'dark' if dark else 'light'}",
        ]
        with (root / "studio.log").open("ab") as log:
            process = subprocess.Popen(
                command, cwd=root, env=env, stdin=subprocess.DEVNULL,
                stdout=log, stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
        try:
            deadline = monotonic() + 15
            while process.poll() is None and monotonic() < deadline:
                try:
                    with urlopen(f"http://127.0.0.1:{port}/_stcore/health", timeout=.5) as response:
                        if response.status == 200:
                            _workers[workspace] = (process, port)
                            return f"http://127.0.0.1:{port}/{route}"
                except (URLError, OSError):
                    sleep(.2)
            raise RuntimeError("Cipher Studio could not start. Check studio.log in the workspace's studio folder.")
        finally:
            if workspace not in _workers:
                _stop(process)


def database_tables(database: Path) -> list[str]:
    from contextlib import closing
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as connection:
        return [row[0] for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        )]


def sample_input(studio: Path, view: str):
    if view == "sql":
        from contextlib import closing
        database = (studio / "data/northwind.db").resolve()
        tables = database_tables(database)
        table = next((name for name in tables if name.lower() == "customers"), tables[0])
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as connection:
            frame = pd.read_sql_query('SELECT * FROM "' + table.replace('"', '""') + '"', connection)
        return table, frame, database
    sample = "dirty_dataset.csv" if view == "pipelines" else "bike_sales_data.csv"
    return sample, pd.read_csv(studio / "data" / sample), None


def run_native(studio, interpreter, workspace, frame, database, request, job):
    import json
    from tempfile import TemporaryDirectory

    root = workspace / "studio"
    root.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=root) as run:
        directory = Path(run)
        frame.to_parquet(directory / "input.parquet", index=False)
        if database:
            request["database"] = str(database)
        env = {**os.environ, "PYTHONPATH": str(studio.resolve()), "PYTHONUTF8": "1",
               "PYTHONDONTWRITEBYTECODE": "1", "CIPHER_STUDIO_IN_APP": "1"}
        java = next((interpreter.parent.parent / "java").glob("jdk-17*/bin/java.exe"), None)
        if java:
            env["JAVA_HOME"] = str(java.parent.parent)
        stage = "Running " + VIEWS[request["view"]][0]
        job.checkpoint(stage)
        with (directory / "agent.log").open("wb") as log:
            process = subprocess.Popen(
                [str(interpreter), "-m", "cipher_studio.native_worker"], cwd=run, env=env,
                stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            try:
                process.stdin.write(json.dumps(request).encode("utf-8"))
                process.stdin.close()
                deadline = monotonic() + 900
                while process.poll() is None:
                    job.checkpoint(stage)
                    if monotonic() >= deadline:
                        raise ValueError("The Studio run exceeded 15 minutes.")
                    sleep(.25)
            finally:
                _stop(process)
        output = directory / "result.json"
        if not output.exists():
            raise ValueError("The agent runtime stopped before returning a result. Check the Studio installation.")
        result = json.loads(output.read_text(encoding="utf-8"))
        if result.get("error"):
            raise ValueError(result["error"])
        return result
