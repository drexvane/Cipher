"""Known-answer benchmarks for the desktop workbench and its file workflows."""

import io
import time
from threading import Event
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook

from dtp.api import web_search
from dtp.api.server import Session, app


@pytest.fixture
def workbench(tmp_path, monkeypatch):
    monkeypatch.setenv("CIPHER_WORKSPACE_DIR", str(tmp_path))
    monkeypatch.setenv("DTP_AGENT_PROVIDER", "keyword")
    monkeypatch.delenv("CIPHER_WORKSPACE_USERS", raising=False)
    with TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000)) as client:
        assert client.get("/").status_code == 200
        yield client


def wait_for_job(client, response):
    assert response.status_code == 202, response.text
    job = response.json()
    until = time.monotonic() + 10
    while job["status"] == "running" and time.monotonic() < until:
        time.sleep(0.02)
        job = client.get("/api/jobs/" + job["id"]).json()
    assert job["status"] == "completed", job
    return job["result"]


def test_prompt_attachment_reuses_uploaded_datasets_and_chat_calculation(workbench):
    source = b"region,category,amount\nEast,Books,10\nWest,Books,30\nEast,Games,50\n"
    assert workbench.post("/api/upload", files={"files": ("orders.csv", source)}).status_code == 200
    wait_for_job(workbench, workbench.post(
        "/api/jobs/import",
        data={"existing": "data/raw/orders.csv"},
        files={"files": ("targets.csv", b"region,target\nEast,80\nWest,90\n")},
    ))
    status = workbench.get("/api/status?compact=true").json()
    assert status["source_paths"] == ["data/raw/orders.csv", "data/raw/targets.csv"]
    tree = workbench.get("/api/workspace/tree").json()["tree"]
    uploads = next(group for group in tree[0]["children"] if group["path"] == "data/raw")
    assert len(uploads["children"]) == 2
    assert workbench.put("/api/table/active", json={"table_name": "orders"}).status_code == 200
    prior = workbench.post("/api/ask", json={
        "question": "Total amount by region",
        "plan": {"metrics": ["sum_amount"], "by": ["region"]},
    }).json()
    assert prior["ok"], prior
    workbench.post("/api/sessions/new")
    continued = workbench.post("/api/ask", json={
        "question": "break down by category",
        "reference_chats": [prior["conversation_id"]],
        "reference_files": [{"name": "definitions.txt", "text": "Categories group similar products."}],
        "dataset_names": ["orders.csv", "targets.csv"],
    }).json()
    assert continued["ok"], continued
    assert continued["conversation_id"] != prior["conversation_id"]
    assert continued["plan"]["metrics"] == ["sum_amount"]
    assert continued["plan"]["by"] == ["category"]
    turns = workbench.get("/api/sessions").json()["sessions"]
    assert turns[-1]["attachments"] == [
        {"kind": "dataset", "name": "orders.csv"}, {"kind": "dataset", "name": "targets.csv"},
        {"kind": "chat", "name": "Total amount by region"}, {"kind": "file", "name": "definitions.txt"},
    ]
    assert "Categories group similar products." not in str(turns)


def test_web_context_joins_the_agent_turn_and_preserves_the_dataset_plan(workbench, monkeypatch):
    requests = []
    inputs = []

    original_ask = Session.ask

    def ask(session, question, **kwargs):
        inputs.append((question, kwargs["references"]))
        return original_ask(session, question, **kwargs)

    def search(url, params, key=""):
        requests.append((url, params, key))
        return {"pages": [
            {"key": "DuckDB", "title": "DuckDB", "excerpt": "An <b>analytical</b> database &amp; query engine."},
            {"key": "DuckDB", "title": "Duplicate"},
        ]}

    monkeypatch.delenv("BRAVE_SEARCH_API_KEY", raising=False)
    monkeypatch.setattr(web_search, "read_search_response", search)
    monkeypatch.setattr(Session, "ask", ask)
    monkeypatch.setattr(web_search, "summarize", lambda question, sources, model: "DuckDB is an analytical engine [1].")
    first = workbench.post("/api/ask", json={"question": "total failed logins by department"}).json()
    assert first["ok"], first
    question = "total failed logins by department"
    lookup = workbench.post("/api/ask", json={
        "question": question, "web_search": True, "conversation_id": first["conversation_id"],
        "reference_files": [{"name": "local.txt", "text": "local reference"}],
    }).json()
    assert requests == [(web_search.WIKIPEDIA_URL, {"q": question, "limit": 5}, "")]
    assert lookup["ok"] and lookup["plan"] == first["plan"]
    assert lookup["records"] == first["records"]
    assert inputs[-1] == (question, [
        {"name": "local.txt", "text": "local reference"},
        {"name": "Web source: DuckDB", "text": "An analytical database & query engine."},
    ])
    assert lookup["web"] == {"provider": "Wikipedia", "context": "DuckDB is an analytical engine [1].", "sources": [{
        "title": "DuckDB", "url": "https://en.wikipedia.org/wiki/DuckDB",
        "snippet": "An analytical database & query engine.",
    }]}
    assert lookup["conversation_id"] == first["conversation_id"]
    next_turn = workbench.post("/api/ask", json={
        "question": "break down by event type", "conversation_id": lookup["conversation_id"],
    }).json()
    assert next_turn["ok"], next_turn
    assert next_turn["plan"]["metrics"] == first["plan"]["metrics"]
    turns = workbench.get("/api/sessions").json()["sessions"]
    assert turns[-2]["web"] == lookup["web"]
    assert turns[-2]["result"]["records"] == lookup["records"]
    assert turns[-2]["attachments"] == [{"kind": "file", "name": "local.txt"}]
    assert "web" not in turns[-1]
    assert len(requests) == 1


def test_search_failure_keeps_the_analysis_available(workbench, monkeypatch):
    def unavailable(query):
        raise web_search.SearchError("Search is unavailable.")

    monkeypatch.setattr(web_search, "search", unavailable)
    result = workbench.post("/api/ask", json={
        "question": "total failed logins by department", "web_search": True,
    }).json()
    assert result["ok"]
    assert result["records"]
    assert result["web"] == {"sources": [], "error": "Search is unavailable."}


def test_web_lookup_uses_configured_provider_and_filters_invalid_links(monkeypatch):
    def search(url, params, key):
        assert url == web_search.BRAVE_URL and params["q"] == "analytics" and key == "test-token"
        return {"web": {"results": [
            {"title": "<em>Valid source</em>", "url": "https://example.org/topic", "description": "Background"},
            {"title": "Invalid", "url": "javascript:alert(1)"},
            {"title": "Invalid", "url": "https://example.org@other.example/topic"},
        ]}}

    monkeypatch.setenv("BRAVE_SEARCH_API_KEY", "test-token")
    monkeypatch.setattr(web_search, "read_search_response", search)
    assert web_search.search("analytics") == ("Brave Search", [
        {"title": "Valid source", "url": "https://example.org/topic", "snippet": "Background"},
    ])


def test_saved_calculation_repeats_known_filters_and_keeps_snapshot_provenance(workbench):
    a = b"region,order_date,amount\nEast,2025-01-01,10\nEast,2025-01-02,\nEast,2025-02-01,100\nWest,2025-01-03,40\n"
    b = b"region,order_date,amount\nEast,2025-01-01,25\nEast,2025-01-02,\nEast,2025-02-01,100\nWest,2025-01-03,40\n"
    fields = {"metrics": ["sum_amount"], "by": ["region"], "where": {"region": ["East"]},
              "date_from": "2025-01-01", "date_to": "2025-01-31", "limit": 1}
    assert workbench.post("/api/upload", files={"files": ("sales.csv", a)}).json()["success"]
    first = wait_for_job(workbench, workbench.post("/api/jobs/pipeline", json={}))["version_id"]
    answer = workbench.post("/api/ask", json={"question": "January East", "plan": fields}).json()
    assert answer["ok"], answer
    assert answer["records"][0]["sum_amount"] == 10
    assert answer["evidence"]["matched_rows"] == 2
    assert answer["evidence"]["filtered_rows"] == 2
    assert answer["evidence"]["missing_inputs"] == {"sum_amount": 1}
    assert "Calculation details" in workbench.get("/api/export/markdown", params={"answer_id": answer["id"]}).text
    pinned = workbench.post("/api/analyses", json={"answer_id": answer["id"]}).json()
    imported = wait_for_job(workbench, workbench.post("/api/jobs/import", files={"files": ("sales.csv", b)}))
    second = workbench.post("/api/pipeline/run", json={}).json()["version_id"]
    result = workbench.post(f'/api/analyses/{pinned["id"]}/refresh', json={"table_name": imported["table_name"]}).json()
    assert result["ok"], result
    assert (result["baseline_snapshot"], result["current_snapshot"]) == (first, second)
    assert result["changes"] == [{"group": {"region": "East"}, "metric": "sum_amount",
                                  "baseline": 10, "current": 25, "change": 15}]
    assert workbench.delete(f"/api/workspace/storage/snapshots/{first}").status_code == 409


def test_join_preview_matches_independent_row_counts(workbench):
    files = [
        ("files", ("orders.csv", b"product_id,amount\nA,5\nA,7\nB,9\nC,11\n")),
        ("files", ("products.csv", b"product_id,category\nA,Red\nA,Blue\nB,Green\nD,Gold\n")),
    ]
    assert workbench.post("/api/upload", files=files).status_code == 200
    request = {"left": "orders", "right": "products", "left_key": "product_id",
               "right_key": "product_id", "kind": "left"}
    result = workbench.post("/api/joins/preview", json=request).json()
    assert result["inner_rows"] == 5 and result["output_rows"] == 6
    assert result["unmatched_left"] == result["unmatched_right"] == 1
    assert result["many_to_many_keys"] == 1 and result["left_rows_repeated"]
    joined = workbench.post("/api/joins/apply", json=request).json()
    assert joined["row_count"] == result["output_rows"]
    overview = workbench.get("/api/pipeline/workbench").json()
    lineage = {**request, "sources": ["data/raw/orders.csv", "data/raw/products.csv"], "rows": 6}
    assert overview["join"] == lineage
    run = wait_for_job(workbench, workbench.post("/api/jobs/pipeline", json={}))
    assert run["join"] == lineage
    assert workbench.get("/api/pipeline/workbench").json()["runs"][0]["join"] == lineage


def test_pipeline_profile_and_partial_runs(workbench, monkeypatch):
    from dtp.api import server

    csv = b"region,amount\nEast,10\nEast,\nWest,30\n"
    assert workbench.post("/api/upload", files={"files": ("amounts.csv", csv)}).json()["success"]
    assert workbench.get("/api/pipeline/workbench").json()["runs"] == []
    profile = workbench.get("/api/pipeline/profile", params={"table_name": "amounts"}).json()
    assert profile["row_count"] == profile["inspected_rows"] == 3
    numeric = next(column for column in profile["columns"] if column["name"] == "amount")
    assert numeric["missing"] == 1 and numeric["missing_pct"] == 33.33
    assert (numeric["distinct"], numeric["min"], numeric["mean"], numeric["max"]) == (2, 10, 20, 30)
    assert workbench.get("/api/pipeline/profile", params={"table_name": "other"}).status_code == 404

    monkeypatch.setattr(server, "PROFILE_ROW_LIMIT", 2)
    monkeypatch.setattr(server, "PROFILE_COLUMN_LIMIT", 1)
    response = workbench.get("/api/pipeline/profile", params={"page": 10}).json()
    assert (response["row_count"], response["inspected_rows"], response["page"], response["pages"]) == (3, 2, 2, 2)
    assert [column["name"] for column in response["columns"]] == ["amount"]
    result = workbench.post("/api/pipeline/run", json={"stop_after": "validate"}).json()
    assert result["version_id"] is None
    run = workbench.get("/api/pipeline/workbench").json()["runs"][0]
    assert run["id"] == result["run_id"]
    assert [stage["name"] for stage in run["stages"]] == ["clean", "validate"]
    assert not run["snapshot_available"]


def test_studio_discovers_four_views_and_shares_only_the_selected_table(workbench, monkeypatch):
    import sqlite3
    from pathlib import Path
    import sys

    import pandas as pd

    from dtp.api import studio_runtime

    monkeypatch.delenv("CIPHER_ENABLE_STUDIO", raising=False)
    assert workbench.get("/api/studio").json()["available"] is False
    assert workbench.post("/api/studio/open", json={"view": "explore"}).status_code == 403
    monkeypatch.setenv("CIPHER_ENABLE_STUDIO", "1")
    monkeypatch.setenv("CIPHER_STUDIO_PYTHON", sys.executable)
    status = workbench.get("/api/studio").json()
    assert status["ready"]
    assert [view["id"] for view in status["views"]] == ["pipelines", "explore", "data", "sql"]
    assert workbench.post("/api/studio/open", json={"view": "../other"}).status_code == 404
    response = workbench.post("/api/upload", files={
        "files": ("sales.csv", b"region,amount\nEast,10\nWest,25\n"),
    })
    assert response.json()["success"]
    observed = []

    def fake_launch(source: Path, workspace: Path, view: str, *, dark: bool) -> str:
        observed.append((workspace / "studio" / "inputs", view, dark))
        assert (source / "cipher_studio" / "entry.py").is_file()
        return "http://127.0.0.1:8100/explore"

    monkeypatch.setattr(studio_runtime, "open_view", fake_launch)
    response = workbench.post("/api/studio/open", json={"view": "explore"})
    assert response.json() == {"url": "http://127.0.0.1:8100/explore"}
    assert not observed[0][0].exists()
    response = workbench.post("/api/studio/open", json={"view": "explore", "use_active": True})
    assert response.status_code == 200
    inputs = observed[1][0]
    assert pd.read_parquet(inputs / "active-table.parquet")["amount"].tolist() == [10, 25]
    with sqlite3.connect(inputs / "active-table.sqlite") as connection:
        assert connection.execute("SELECT sum(amount) FROM active_table").fetchone() == (35,)


def test_native_studio_previews_and_runs_without_an_external_dashboard(workbench, monkeypatch):
    import sys
    from dtp.api import studio_runtime

    monkeypatch.setenv("CIPHER_ENABLE_STUDIO", "1")
    monkeypatch.setenv("CIPHER_STUDIO_PYTHON", sys.executable)
    workbench.post("/api/upload", files={"files": ("sales.csv", b"amount\n10\n25\n")}).raise_for_status()

    def run(source, interpreter, workspace, frame, database, request, job):
        job.checkpoint("Analyzing")
        assert database is None
        return {"view": request["view"], "total": int(frame["amount"].sum())}

    monkeypatch.setattr(studio_runtime, "run_native", run)
    for view in ("pipelines", "explore", "data", "sql"):
        preview = workbench.get("/api/studio/input", params={"view": view, "use_active": True}).json()
        assert preview["preview"]["data"] == [[10], [25]]
        response = workbench.post("/api/jobs/studio", json={
            "view": view, "question": "Sum amount", "use_active": True, "model": "local",
        })
        assert wait_for_job(workbench, response) == {"view": view, "total": 35}
    assert len(workbench.get("/api/studio/input", params={"view": "sql"}).json()["tables"]) > 1


def test_working_folder_lists_datasets_and_previews_files_within_the_grant(workbench, tmp_path):
    from dtp.api.workspace_folders import grant_folder

    folder = tmp_path / "Project"
    nested = folder / "data"
    nested.mkdir(parents=True)
    dataset = nested / "sales.csv"
    dataset.write_text("region,amount\nEast,10\nWest,25\n")
    (folder / "README.md").write_text("# Project")
    (tmp_path / "outside.txt").write_text("outside the grant")
    assert workbench.get("/api/workspace/folder/datasets").status_code == 404
    ticket = grant_folder(folder)
    assert workbench.post("/api/workspace/folder", json={"ticket": ticket}).json() == {"name": "Project"}
    assert workbench.post("/api/workspace/folder", json={"ticket": ticket}).status_code == 403
    choices = workbench.get("/api/workspace/context").json()["files"]
    assert {item["path"]: item["kind"] for item in choices if item["path"].startswith("folder/")} == {
        "folder/data/sales.csv": "dataset", "folder/README.md": "file",
    }
    root = workbench.get("/api/workspace/folder/tree").json()
    assert [(item["path"], item["type"]) for item in root["children"]] == [
        ("folder/data", "directory"), ("folder/README.md", "file"),
    ]
    assert workbench.get("/api/workspace/folder/datasets").json()["datasets"] == [
        {"name": "sales.csv", "path": "folder/data/sales.csv", "directory": "data"}
    ]
    assert workbench.get("/api/workspace/file", params={"path": "folder/README.md"}).json()["content"] == "# Project"
    assert workbench.get("/api/workspace/file", params={"path": "folder/../outside.txt"}).status_code == 404
    for _ in range(2):
        response = workbench.post("/api/workspace/load", json={"path": "folder/data/sales.csv"})
        assert response.status_code == 200, response.text
    tree = workbench.get("/api/workspace/tree").json()
    assert tree["folder_source"] == "folder/data/sales.csv"
    assert tree["active_file"] == "data/raw/sales.csv"
    assert list(tmp_path.glob("*/uploads/*.csv"))[0].read_bytes() == dataset.read_bytes()
    assert len(list(tmp_path.glob("*/uploads/*.csv"))) == 1
    with TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50001)) as other:
        assert other.get("/api/workspace/folder/tree").status_code == 404


def test_workspace_documents_open_in_place_and_are_included_in_backups(workbench):
    document = io.BytesIO()
    with ZipFile(document, "w") as archive:
        archive.writestr("word/document.xml",
                         '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                         '<w:body><w:p><w:r><w:t>Project brief</w:t></w:r></w:p></w:body></w:document>')
    response = workbench.post("/api/workspace/documents", files=[
        ("files", ("brief.docx", document.getvalue())),
        ("files", ("image.png", b"fixture")),
    ])
    assert response.status_code == 201
    assert response.json()["paths"] == ["documents/brief.docx", "documents/image.png"]
    preview = workbench.get("/api/workspace/file", params={"path": "documents/brief.docx"}).json()
    assert preview["content"] == "Project brief" and not preview["is_tabular"]
    media = workbench.get("/api/workspace/document-content", params={"path": "documents/image.png"})
    assert media.headers["content-type"] == "image/png"
    assert media.headers["x-content-type-options"] == "nosniff"
    backup = workbench.get("/api/workspace/backup")
    with ZipFile(io.BytesIO(backup.content)) as archive:
        assert archive.read("documents/brief.docx") == document.getvalue()
    assert workbench.post("/api/workspace/load", json={"path": "documents/brief.docx"}).status_code == 422


def test_import_review_sheet_and_type_are_used_by_later_validation(workbench):
    workbook = Workbook()
    workbook.active.append(["ignored", "price"])
    workbook.active.append(["x", 30])
    sheet = workbook.create_sheet("Budget")
    sheet.append(["category", "cost"])
    sheet.append([" East ", 5])
    sheet.append(["West", 20])
    content = io.BytesIO()
    workbook.save(content)
    options = '{"start.xlsx":{"sheet_name":"Budget","column_types":{"cost":"text"}}}'
    file = ("start.xlsx", content.getvalue())
    preview = workbench.post("/api/import/preview", files={"file": file}, data={"options": options}).json()
    assert preview["sheets"] == ["Sheet", "Budget"]
    assert preview["before"][0]["category"] == " East "
    assert preview["after"][0] == {"category": "East", "cost": "5"}
    assert workbench.post("/api/upload", files={"files": file}, data={"options": options}).json()["success"]
    snapshot = workbench.post("/api/pipeline/run", json={}).json()
    assert snapshot["ok"], snapshot
    assert workbench.get("/api/table/data").json()["rows"][0]["cost"] == "5"


def test_backup_roundtrip_includes_reports_snapshots_and_analyses(workbench):
    files = {"files": ("small.csv", b"region,amount\nEast,10\nWest,30\n")}
    assert workbench.post("/api/upload", files=files).json()["success"]
    result = workbench.post("/api/pipeline/run", json={}).json()
    snapshot = result["version_id"]
    answer = workbench.post("/api/ask", json={"question": "total amount by region"}).json()
    pin = workbench.post("/api/analyses", json={"answer_id": answer["id"]}).json()
    backup = workbench.get("/api/workspace/backup")
    assert backup.status_code == 200
    workbench.post("/api/reset")
    workbench.delete(f'/api/analyses/{pin["id"]}')
    assert workbench.post("/api/workspace/restore", files={"backup": ("backup.zip", backup.content)}).status_code == 200
    assert workbench.get("/api/status?compact=true").json()["snapshot_id"] == snapshot
    assert workbench.get("/api/analyses").json()["analyses"][0]["id"] == pin["id"]
    assert workbench.get("/api/export/json", params={"answer_id": answer["id"]}).status_code == 200
    pipeline = workbench.get("/api/pipeline/workbench").json()
    assert pipeline["runs"][0]["id"] == result["run_id"]
    assert pipeline["runs"][0]["snapshot_id"] == snapshot
    assert pipeline["runs"][0]["snapshot_available"]
    unsafe = io.BytesIO()
    with ZipFile(unsafe, "w") as archive:
        archive.writestr("../outside", "reject")
    assert workbench.post("/api/workspace/restore", files={"backup": ("bad.zip", unsafe.getvalue())}).status_code == 400
    assert workbench.get("/api/export/json", params={"answer_id": answer["id"]}).status_code == 200



def test_cancelling_a_background_validation_keeps_previous_snapshot_readable(workbench, monkeypatch):
    from dtp.api import server

    assert workbench.post("/api/upload", files={"files": ("sales.csv", b"region,amount\nEast,10\nWest,20\n")}).status_code == 200
    prior = workbench.post("/api/pipeline/run", json={}).json()["version_id"]
    started, release = Event(), Event()
    original = server.prepare_dataset

    def held(*args, **kwargs):
        started.set()
        assert release.wait(5)
        return original(*args, **kwargs)

    monkeypatch.setattr(server, "prepare_dataset", held)
    job = workbench.post("/api/jobs/pipeline", json={}).json()
    try:
        assert started.wait(5)
        assert workbench.get("/api/status?compact=true").json()["snapshot_id"] == prior
        assert workbench.delete("/api/jobs/" + job["id"]).status_code == 200
    finally:
        release.set()
    until = time.monotonic() + 5
    while job["status"] == "running" and time.monotonic() < until:
        time.sleep(0.02)
        job = workbench.get("/api/jobs/" + job["id"]).json()
    assert job["status"] == "cancelled"
    assert [item["id"] for item in workbench.get("/api/snapshots").json()["snapshots"]] == [prior]
