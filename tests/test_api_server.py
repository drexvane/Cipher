"""Automated verification suite for the Cipher FastAPI backend and web server.

Tests:
- API status & schema discovery endpoint
- Dynamic prompt generation
- In-memory zero-hallucination OLAP query execution (/api/ask)
- Single and multi-file CSV ingestion (/api/upload)
- Executive reports and data export endpoints (/api/export)
- Reset conversation memory (/api/reset)
"""

from pathlib import Path
import pytest
from fastapi.testclient import TestClient

from dtp.api.server import app

client = TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000))
SAMPLE_CSV = Path(__file__).resolve().parents[1] / "data" / "sample_datasets" / "ecommerce_orders.csv"
EDUCATION_CSV = Path(__file__).resolve().parents[1] / "data" / "sample_datasets" / "education_students.csv"


@pytest.fixture(autouse=True)
def clean_catalog(tmp_path, monkeypatch):
    monkeypatch.setenv("CIPHER_WORKSPACE_DIR", str(tmp_path))
    monkeypatch.setenv("DTP_AGENT_PROVIDER", "keyword")
    monkeypatch.delenv("CIPHER_WORKSPACE_USERS", raising=False)
    client.cookies.clear()
    assert client.get("/").status_code == 200
    yield
    from dtp import metrics as M
    M.set_active_catalog(None)


def test_workspace_category_counts_follow_selected_table():
    path = "data/sample_datasets/education_students.csv"
    choices = client.get("/api/workspace/context").json()["files"]
    assert {"name": EDUCATION_CSV.name, "path": path, "kind": "dataset"} in choices
    assert client.post("/api/workspace/load", json={"path": path}).is_success
    for question in ("how many females are there in dataset education_students", "tell me the no of females"):
        answer = client.post("/api/ask", json={"question": question}).json()
        assert answer["records"][0]["row_count"] == 208
        assert answer["plan"]["where"] == {"sex": ["F"]}
    csv = b"gender,region,amount\nFemale,East,3\nMale,West,4\nMale,East,2\n"
    assert client.post("/api/upload", files={"files": ("other.csv", csv, "text/csv")}).is_success
    for question, count in (("tell me the no of females", 1), ("count East", 2)):
        answer = client.post("/api/ask", json={"question": question}).json()
        assert answer["records"][0]["row_count"] == count


def test_chat_token_quota(monkeypatch, tmp_path):
    from dtp.api import server
    from dtp.api.storage import write_json

    path = "/api/token-quota"
    now = 1_800_000_000_000
    five_hours_ms = 18_000_000
    monkeypatch.setattr(server, "token_clock_ms", lambda: now)
    question = {"question": "total failed logins by department"}
    write_json(tmp_path / client.cookies.get(server.COOKIE) / "token-quota.json",
               {"day": "2027-01-15", "used": 10, "limit": 10})
    assert client.get(path).json() == {
        "used": 0, "limit": 100_000, "reset_at": None, "server_now": now, "exhausted": False,
    }
    assert not client.put(path, json={"limit": 1_000_000_000}).is_success
    assert client.post("/api/ask", json=question).is_success
    assert client.get(path).json()["reset_at"] is None
    assert not (tmp_path / "token-windows" / "local.json").exists()

    now += 17_000
    first_reset = now + five_hours_ms
    original = server.client.KeywordModel.respond
    counts = iter((60_000, 40_000, 15))

    def metered(*args, **kwargs):
        if kwargs.get("tools"):
            server.client.record_tokens(next(counts))
        return original(*args, **kwargs)

    monkeypatch.setattr(server.client.KeywordModel, "respond", metered)
    answer = client.post("/api/ask", json=question)
    assert answer.is_success
    retry = f"/api/sessions/{answer.json()['id']}/retry"
    assert client.get(path).json()["used"] == 60_000
    assert client.get(path).json()["reset_at"] == first_reset
    now += 60_000
    assert client.post(retry).is_success
    assert client.get(path).json() == {
        "used": 100_000, "limit": 100_000, "reset_at": first_reset, "server_now": now, "exhausted": True,
    }
    assert client.post("/api/ask", json=question).status_code == 429
    assert client.post(retry).status_code == 429
    assert client.get("/api/sessions").json()["sessions"]

    workspace_cookie = client.cookies.get(server.COOKIE)
    server._workspaces.pop(workspace_cookie)
    server._token_windows.clear()
    assert client.get("/api/sessions").json()["sessions"]
    assert client.get(path).json()["reset_at"] == first_reset
    with TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000)) as new_session:
        assert new_session.get(path).json()["used"] == 100_000
        assert new_session.cookies.get(server.COOKIE) != workspace_cookie
        assert new_session.post("/api/ask", json=question).status_code == 429

    now = first_reset - 1
    blocked = client.post("/api/ask", json=question)
    assert blocked.status_code == 429 and blocked.headers["Retry-After"] == "1"
    now = first_reset
    assert client.get(path).json() == {
        "used": 0, "limit": 100_000, "reset_at": None, "server_now": now, "exhausted": False,
    }
    assert client.post("/api/ask", json=question).is_success
    assert client.get(path).json()["used"] == 15
    assert client.get(path).json()["reset_at"] == now + five_hours_ms


def test_chat_token_quota_retries_failed_storage_without_losing_usage(monkeypatch):
    from dtp.api import server

    original_write = server.write_json
    unavailable = True
    reported = []

    def write(path, value):
        if unavailable and path.parent.name == "token-windows":
            raise OSError("Quota storage unavailable")
        original_write(path, value)

    original_respond = server.client.KeywordModel.respond

    def metered(*args, **kwargs):
        if kwargs.get("tools"):
            reported.append(100_000)
            server.client.record_tokens(reported[-1])
        return original_respond(*args, **kwargs)

    monkeypatch.setattr(server, "write_json", write)
    monkeypatch.setattr(server.client.KeywordModel, "respond", metered)
    question = {"question": "total failed logins by department"}
    assert client.post("/api/ask", json=question).status_code == 503
    assert client.post("/api/ask", json=question).status_code == 503
    assert reported == [100_000]

    unavailable = False
    assert client.get("/api/token-quota").json()["used"] == 100_000
    assert client.post("/api/ask", json=question).status_code == 429


def test_api_status_endpoint():
    response = client.get("/api/status")
    assert response.status_code == 200
    data = response.json()
    assert "dataset_name" in data
    assert data["row_count"] > 0
    assert data["col_count"] > 0
    assert 0 <= data["quality_score"] <= 100.0
    assert len(data["starter_prompts"]) > 0


def test_api_prompts_endpoint():
    response = client.get("/api/prompts")
    assert response.status_code == 200
    data = response.json()
    assert "prompts" in data
    assert isinstance(data["prompts"], list)
    assert len(data["prompts"]) > 0


def test_api_ask_natural_query():
    # Ask deterministic query
    payload = {"question": "total failed logins by department"}
    response = client.post("/api/ask", json=payload)
    assert response.status_code == 200
    data = response.json()

    assert data["ok"] is True
    assert data["summary"]
    assert len(data["tiles"]) > 0
    assert data["figure"] is not None
    assert "data" in data["figure"]
    assert "layout" in data["figure"]
    assert len(data["columns"]) >= 2
    assert len(data["records"]) > 0
    assert "plan" in data
    assert len(data["follow_ups"]) > 0


def test_api_sessions_endpoint_tracks_and_reset_turns():
    client.post("/api/reset")
    initial = client.get("/api/sessions")
    assert initial.status_code == 200
    assert initial.json()["sessions"] == []

    response = client.post("/api/ask", json={"question": "total failed logins by department"})
    assert response.status_code == 200
    sessions = client.get("/api/sessions").json()["sessions"]
    assert len(sessions) == 1
    assert sessions[0]["subject"] == "Total failed logins by department"
    assert len(sessions[0]["subject"]) <= 56
    assert sessions[0]["time"]
    assert sessions[0]["status"] == "ready"

    client.post("/api/reset")
    assert client.get("/api/sessions").json()["sessions"] == []


def test_answer_details_feedback_and_retry_survive_workspace_reload(monkeypatch):
    from dtp.api import server
    from dtp.agent.session import Session

    seen = []
    original_ask = Session.ask

    def capture_ask(session, question, *, references=None, reference_plan=None):
        seen.append((session.plan.to_dict() if session.plan is not None else None, references))
        return original_ask(session, question, references=references, reference_plan=reference_plan)

    monkeypatch.setattr(Session, "ask", capture_ask)
    question = "total failed logins by department"
    reference = {"name": "definitions.txt", "text": "Private workspace context."}
    first = client.post("/api/ask", json={"question": question, "reference_files": [reference]}).json()
    assert first["ok"]
    answer_url = f"/api/sessions/{first['id']}"
    assert client.patch(f"{answer_url}/feedback", json={"rating": "positive"}).json() == {"rating": "positive"}
    assert client.patch(f"{answer_url}/feedback", json={"rating": "maybe"}).status_code == 422
    saved = client.post("/api/analyses", json={"answer_id": first["id"], "name": "Failed logins"}).json()
    second = client.post("/api/ask", json={
        "question": "total failed logins by user id", "conversation_id": first["conversation_id"],
    }).json()
    assert second["ok"]
    assert seen[-1][0] == first["plan"]
    workspace = server._workspaces.pop(client.cookies.get(server.COOKIE))
    workspace.warehouse.close()

    history = client.get("/api/sessions").json()["sessions"]
    assert history[0]["feedback"] == "positive"
    assert history[0]["saved_analyses"] == [saved]
    assert history[0]["run_sources"]["table_name"] == first["table_name"]
    assert "retry_context" not in history[0]
    assert "Private workspace context" not in str(history)

    retried = client.post(f"{answer_url}/retry").json()
    assert retried["ok"]
    assert retried["conversation_id"] == first["conversation_id"]
    assert retried["id"] not in {first["id"], second["id"]}
    assert seen[-1] == (None, [reference])
    assert client.get(f"/api/export/json?answer_id={first['id']}").status_code == 200
    assert client.patch(f"{answer_url}/feedback", json={"rating": None}).json() == {"rating": None}


def test_chat_metadata_and_independent_branch_survive_workspace_reload():
    from dtp.api import server

    first = client.post("/api/ask", json={"question": "total failed logins by department"}).json()
    chat = first["conversation_id"]
    second = client.post("/api/ask", json={"question": "total failed logins by user id", "conversation_id": chat}).json()
    assert first["ok"] and second["ok"]
    metadata = {"title": " Access review ", "pinned": True, "unread": True,
                "archived": True, "project": "Security", "section": "Reports"}
    assert client.patch(f"/api/chats/{chat}", json=metadata).json() == {**metadata, "title": "Access review"}
    assert client.patch(f"/api/chats/{chat}", json={"title": "x" * 121}).status_code == 422

    fork = client.post(f"/api/chats/{chat}/branch")
    assert fork.status_code == 201
    branch_id = fork.json()["id"]
    assert branch_id != chat
    workspace = server._workspaces.pop(client.cookies.get(server.COOKIE))
    workspace.warehouse.close()
    saved = client.get("/api/sessions").json()
    assert saved["chats"][chat]["archived"] is True
    assert saved["chats"][branch_id] == {"title": "Access review (branch)", "project": "Security", "section": "Reports"}
    branched = [turn for turn in saved["sessions"] if turn["conversation_id"] == branch_id]
    assert [turn["question"] for turn in branched] == [first["question"], second["question"]]
    assert all(turn["result"]["id"] == turn["id"] and turn["result"]["conversation_id"] == branch_id for turn in branched)
    assert all(turn["id"] not in {first["id"], second["id"]} for turn in branched)
    export = "/api/export/markdown?answer_id="
    branch_export = client.get(export + branched[0]["id"])
    assert branch_export.status_code == 200
    assert branch_export.content == client.get(export + first["id"]).content

    with TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50001)) as another_workspace:
        assert another_workspace.patch(f"/api/chats/{chat}", json={"archived": False}).status_code == 404
    assert client.delete(f"/api/chats/{chat}").json() == {"ok": True, "remaining": 2}
    assert client.get(export + first["id"]).status_code == 404
    assert not (workspace.root / "answers" / f"{first['id']}.md").exists()
    assert client.get(export + branched[0]["id"]).status_code == 200
    assert client.delete(f"/api/chats/{chat}").json()["remaining"] == 2
    assert chat not in client.get("/api/sessions").json()["chats"]
    assert client.post("/api/reset").status_code == 200
    assert client.get("/api/sessions").json() == {"sessions": [], "chats": {}}


def test_api_upload_csv_dataset_persists_to_workspace():
    assert EDUCATION_CSV.exists()
    with open(EDUCATION_CSV, "rb") as f:
        files = [("files", ("education_students.csv", f.read(), "text/csv"))]
        response = client.post("/api/upload", files=files)

    assert response.status_code == 200
    data = response.json()
    assert data["success"] is True
    assert data["dataset_name"] == "education_students.csv"
    assert data["file_path"] == "data/raw/education_students.csv"
    assert data["row_count"] == 395
    assert data["col_count"] >= 30
    assert len(data["profile"]["measures"]) > 0
    assert len(data["profile"]["dimensions"]) > 0

    workspace_file = client.get("/api/workspace/file", params={"path": data["file_path"]})
    assert workspace_file.status_code == 200
    assert workspace_file.json()["content"] == EDUCATION_CSV.read_text(encoding="utf-8")


def test_api_export_endpoints_after_query():
    # Execute query first
    client.post("/api/ask", json={"question": "total failed logins by department"})

    # Markdown report export
    md_res = client.get("/api/export/markdown")
    assert md_res.status_code == 200
    assert "# ✦ Cipher Executive Data Intelligence Report" in md_res.text

    # Standalone HTML report export
    html_res = client.get("/api/export/html")
    assert html_res.status_code == 200
    assert "<!DOCTYPE html>" in html_res.text
    assert "Cipher Intelligence Report" in html_res.text

    # CSV export
    csv_res = client.get("/api/export/csv")
    assert csv_res.status_code == 200
    assert len(csv_res.content) > 0


def test_api_workspace_tree_and_text_file_preview():
    response = client.get("/api/workspace/tree")
    assert response.status_code == 200
    tree = response.json()["tree"]
    assert tree[0]["type"] == "directory"
    assert tree[0]["path"] == "."
    assert tree[0]["children"]
    root_children = tree[0]["children"]
    assert {entry["name"] for entry in root_children} == {"Sample datasets", "Uploads", "Documents"}
    path = "data/sample_datasets/ecommerce_orders.csv"
    file_response = client.get("/api/workspace/file", params={"path": path})
    assert file_response.status_code == 200
    file_data = file_response.json()
    assert file_data["path"] == path
    assert file_data["extension"] == ".csv"
    assert file_data["lines_count"] > 0
    assert file_data["is_tabular"] is True


def test_api_workspace_file_rejects_missing_and_outside_paths():
    missing = client.get("/api/workspace/file", params={"path": "does-not-exist.txt"})
    assert missing.status_code == 404

    outside = client.get("/api/workspace/file", params={"path": "../../outside.txt"})
    assert outside.status_code == 404


def test_api_reset_session():
    response = client.post("/api/reset")
    assert response.status_code == 200
    assert response.json()["ok"] is True


def test_validation_and_snapshot_follow_the_selected_file():
    upload = {"files": ("custom.csv", b"department,amount\nWest,10\nEast,20\n", "text/csv")}
    assert client.post("/api/upload", files=upload).json()["validation_status"] == "unvalidated"
    assert client.get("/api/pipeline/validation").json()["ok"] is None
    result = client.post("/api/pipeline/run", json={}).json()
    assert result["ok"] is True
    assert result["sources"] == ["data/raw/custom.csv"]
    status = client.get("/api/status").json()
    assert status["snapshot_id"] == result["version_id"]
    assert status["row_count"] == 2
    assert status["validation_status"] == "passed"

    invalid = {"files": ("invalid.csv", b"department,amount\nWest,\nEast,\n", "text/csv")}
    assert client.post("/api/upload", files=invalid).status_code == 200
    failed = client.post("/api/pipeline/run", json={}).json()
    assert failed["ok"] is False
    assert failed["sources"] == ["data/raw/invalid.csv"]
    assert failed["version_id"] is None
    assert failed["run_id"] != result["run_id"]


def test_upload_rejection_and_filename_collision():
    good = {"files": ("orders.csv", b"region,amount\nEast,20\n", "text/csv")}
    first = client.post("/api/upload", files=good).json()
    second = client.post("/api/upload", files=good).json()
    assert first["file_path"] != second["file_path"]
    bad = [
        ("files", ("new.csv", b"region,amount\nWest,18\n", "text/csv")),
        ("files", ("bad.csv", b"", "text/csv")),
    ]
    assert client.post("/api/upload", files=bad).status_code == 400
    assert client.get("/api/status").json()["file_path"] == second["file_path"]
    assert client.get("/api/workspace/file", params={"path": "data/raw/new.csv"}).status_code == 404


def test_session_ids_and_exports_remain_bound_to_selected_answer():
    first = client.post("/api/ask", json={"question": "total failed logins by department"}).json()
    assert first["ok"] is True
    assert first["primary_chart"] == first["figure"]
    assert "studio_kpis" not in first
    first_csv = client.get("/api/export/csv", params={"answer_id": first["id"]}).content
    assert client.post("/api/sessions/new").status_code == 200
    second = client.post("/api/ask", json={"question": "average risk score by department"}).json()
    assert second["ok"] is True
    assert first["conversation_id"] != second["conversation_id"]
    assert client.get("/api/export/csv", params={"answer_id": first["id"]}).content == first_csv
    assert client.delete(f"/api/sessions/{first['id']}").status_code == 200
    third = client.post(
        "/api/ask",
        json={"question": "total failed logins by department", "conversation_id": second["conversation_id"]},
    ).json()
    assert third["id"] not in {first["id"], second["id"]}
    assert third["conversation_id"] == second["conversation_id"]
    assert client.get("/api/export/csv", params={"answer_id": first["id"]}).status_code == 404


def test_grouped_average_and_overall_average_use_the_same_plan():
    data = b"region,amount\nEast,10\nEast,20\nWest,90\n"
    assert client.post("/api/upload", files={"files": ("amounts.csv", data, "text/csv")}).status_code == 200
    answer = client.post("/api/ask", json={"question": "average amount by region"}).json()
    assert answer["ok"] is True
    assert sorted(record["avg_amount"] for record in answer["records"]) == [15, 90]
    assert answer["tiles"][0]["value"] == "$40.00"
    assert answer["primary_chart"] == answer["figure"]


def test_restart_restores_snapshot_history_reports_and_preferences():
    from dtp.api import server

    content = b"region,amount\nEast,10\nEast,20\nWest,90\n"
    response = client.post("/api/upload", files={"files": ("history.csv", content, "text/csv")})
    assert response.status_code == 200
    snapshot = client.post("/api/pipeline/run", json={}).json()["version_id"]
    answer = client.post("/api/ask", json={"question": "total amount by region"}).json()
    assert answer["ok"]
    exported = client.get("/api/export/csv", params={"answer_id": answer["id"]}).content
    assert client.put("/api/preferences", json={"theme": "dark"}).status_code == 200
    assert client.put("/api/preferences", json={"display_name": "  Ada   Lovelace  "}).json() == {
        "theme": "dark", "display_name": "Ada Lovelace",
    }

    server._workspaces.clear()
    assert client.get("/api/preferences").json() == {"theme": "dark", "display_name": "Ada Lovelace"}
    assert client.put("/api/preferences", json={"theme": "light"}).json() == {
        "theme": "light", "display_name": "Ada Lovelace",
    }
    assert client.put("/api/preferences", json={"display_name": ""}).json() == {"theme": "light"}
    status = client.get("/api/status?compact=true").json()
    assert status["snapshot_id"] == snapshot
    assert status["conversation_id"] == answer["conversation_id"]
    assert client.get("/api/export/csv", params={"answer_id": answer["id"]}).content == exported
    continued = client.post("/api/ask", json={
        "conversation_id": answer["conversation_id"], "question": "top 1",
    }).json()
    assert continued["ok"]
    assert continued["conversation_id"] == answer["conversation_id"]
    assert continued["plan"]["metrics"] == answer["plan"]["metrics"]
    assert continued["plan"]["limit"] == 1

    client.post("/api/reset")
    server._workspaces.clear()
    assert client.get("/api/sessions").json()["sessions"] == []
    assert client.get("/api/export/csv", params={"answer_id": answer["id"]}).status_code == 404


def test_snapshot_reopens_its_own_rows_after_loading_another_dataset():
    first = {"files": ("one.csv", b"region,amount\nEast,10\nWest,99\n", "text/csv")}
    second = {"files": ("two.csv", b"region,amount\nNorth,80\nSouth,70\n", "text/csv")}
    assert client.post("/api/upload", files=first).status_code == 200
    snapshot = client.post("/api/pipeline/run", json={}).json()["version_id"]
    assert client.post("/api/upload", files=second).status_code == 200
    listed = client.get("/api/snapshots").json()["snapshots"]
    assert listed[0]["id"] == snapshot and not listed[0]["active"]
    assert client.post(f"/api/snapshots/{snapshot}/open").status_code == 200
    rows = client.get("/api/table/data", params={"sort_col": "amount", "sort_dir": "desc"}).json()["rows"]
    assert [row["amount"] for row in rows] == [99, 10]
    assert client.get("/api/snapshots").json()["snapshots"][0]["active"]


def test_table_paging_and_search_treat_percent_as_literal():
    upload = {"files": ("labels.csv", b"label,amount\n50% gain,10\nNo change,8\n25% loss,5\n", "text/csv")}
    assert client.post("/api/upload", files=upload).status_code == 200
    params = {"search": "%", "page_size": 1, "page": 2, "sort_col": "amount", "sort_dir": "desc"}
    result = client.get("/api/table/data", params=params).json()
    assert result["total_rows"] == result["total_pages"] == 2
    assert result["rows"] == [{"label": "25% loss", "amount": 5}]
    assert client.get("/api/table/data", params={"table_name": "missing"}).status_code == 404


def test_multifile_analysis_follows_selected_table_across_snapshots_and_restart():
    from dtp.api import server

    files = [
        ("files", ("orders-east.csv", b"region,amount\nEast,10\nWest,20\nNorth,30\n", "text/csv")),
        ("files", ("orders east.csv", b"region,expense\nEast,100\nWest,200\n", "text/csv")),
    ]
    uploaded = client.post("/api/upload", files=files).json()
    assert uploaded["table_name"] == "orders_east"
    first = client.post("/api/ask", json={"question": "total amount by region"}).json()
    assert first["ok"] and sum(row["sum_amount"] for row in first["records"]) == 60

    picked = client.put("/api/table/active", json={"table_name": "orders_east_2"}).json()
    assert picked["file_path"] == "data/raw/orders east.csv"
    assert picked["profile"]["active_rows"] == 2
    assert client.post("/api/ask", json={
        "conversation_id": first["conversation_id"], "question": "top 1",
    }).status_code == 409
    answer = client.post("/api/ask", json={"question": "total expense by region"}).json()
    assert answer["ok"], answer
    assert sum(row["sum_expense"] for row in answer["records"]) == 300

    snapshot = client.post("/api/pipeline/run", json={}).json()["version_id"]
    assert client.get("/api/status?compact=true").json()["table_name"] == "orders_east_2"
    server._workspaces.clear()
    restored = client.get("/api/status?compact=true").json()
    assert restored["table_name"] == "orders_east_2" and restored["snapshot_id"] == snapshot
    answer = client.post("/api/ask", json={"question": "total expense by region"}).json()
    assert answer["ok"] and sum(row["sum_expense"] for row in answer["records"]) == 300
    structured = client.get("/api/export/json", params={"answer_id": answer["id"]}).json()
    assert structured["records"] == answer["records"]
    assert structured["table_name"] == "orders_east_2" and structured["snapshot_id"] == snapshot


def test_shared_workspaces_require_authentication_and_isolate_data(monkeypatch):
    monkeypatch.setenv("CIPHER_WORKSPACE_USERS", '{"one":"one-password","two":"two-password"}')
    with TestClient(app, base_url="https://cipher.example") as shared:
        assert shared.get("/").status_code == 401
        one = ("one", "one-password")
        two = ("two", "two-password")
        assert shared.get("/", auth=one).status_code == 200
        assert shared.get("/api/preferences", auth=one).json() == {"display_name": "one"}
        assert shared.put("/api/preferences", auth=one, json={"display_name": "First User"}).json() == {
            "display_name": "First User",
        }
        assert shared.get("/api/preferences", auth=two).json() == {"display_name": "two"}
        query = {"question": "total failed logins by department"}
        answer = shared.post("/api/ask", json=query, auth=one).json()
        assert answer["ok"] is True
        params = {"answer_id": answer["id"]}
        assert shared.get("/api/export/csv", params=params, auth=two).status_code == 404
        assert shared.post("/api/reset", auth=two).status_code == 200
        assert shared.get("/api/export/csv", params=params, auth=one).status_code == 200
        upload = {"files": ("private.csv", b"region,amount\nEast,20\n", "text/csv")}
        stored = shared.post("/api/upload", files=upload, auth=one).json()
        path = stored["file_path"]
        assert shared.get("/api/workspace/file", params={"path": path}, auth=one).status_code == 200
        assert shared.get("/api/workspace/file", params={"path": path}, auth=two).status_code == 404
        assert shared.get("/api/status", auth=two).json()["file_path"] != path
        assert shared.get("/api/sessions", auth=two).json()["sessions"] == []
