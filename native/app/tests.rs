use super::*;
use workspace::Workspace;

#[test]
fn token_window_starts_with_usage_and_persists_across_workspaces() {
    let f = Fixture::new();
    let mut w = f.workspace();
    w.state["quota"] = json!({"day":"legacy","used":1,"limit":1});
    assert_eq!(w.quota().unwrap()["limit"], 100_000);
    assert!(w.quota().unwrap()["reset_at"].is_null());

    let answer = call(&mut w, "POST", "ask", json!({"question":"count rows"}));
    w.save().unwrap();
    let admission = w.admit_tokens().unwrap();
    admission.record(0).unwrap();
    assert!(w.quota().unwrap()["reset_at"].is_null());
    let before = quota::server_now();
    admission.record(99_999).unwrap();
    let started = w.quota().unwrap();
    let reset = started["reset_at"].as_i64().unwrap();
    assert!(reset >= before + 18_000_000);
    assert!(reset <= started["server_now"].as_i64().unwrap() + 18_000_000);
    admission.record(8).unwrap();
    drop(admission);

    let mut restored = f.workspace();
    let exhausted = restored.quota().unwrap();
    assert_eq!(exhausted["used"], 100_007);
    assert_eq!(exhausted["reset_at"], reset);
    assert_eq!(exhausted["exhausted"], true);
    let retry = format!("sessions/{}/retry", string(&answer["id"]));
    for (path, body) in [("ask", json!({"question":"count rows"})), (&retry, json!({}))] {
        let error = restored.route("POST", path, &V::Null, &body, vec![], &Grants::default())
            .err().expect("exhausted quota should reject submissions");
        assert!(error.is::<quota::Exhausted>());
    }
    assert!(restored.route("PUT", "token-quota", &V::Null, &json!({"limit":1_000_000}), vec![], &Grants::default()).is_err());
    assert_eq!(call(&mut restored, "GET", "sessions", V::Null)["sessions"][0]["id"], answer["id"]);

    atomic(&restored.root.join("token-window.json"), br#"{"used":100007,"reset_at":1}"#).unwrap();
    let idle = restored.quota().unwrap();
    assert_eq!(idle["used"], 0);
    assert_eq!(idle["exhausted"], false);
    assert!(idle["reset_at"].is_null());
    restored.admit_tokens().unwrap().record(3).unwrap();
    assert_eq!(restored.quota().unwrap()["used"], 3);
}

#[test]
fn documents_and_type_overrides_survive_snapshot() {
    use zip::{write::SimpleFileOptions, ZipWriter};
    let mut zip = ZipWriter::new(std::io::Cursor::new(vec![]));
    zip.start_file("word/document.xml", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(b"<w:document xmlns:w='x'><w:p><w:t>Sales &amp; costs</w:t></w:p></w:document>")
        .unwrap();
    assert_eq!(
        workspace::document_text(&zip.finish().unwrap().into_inner()).unwrap(),
        "Sales & costs"
    );
    let f = Fixture::new();
    let mut w = f.workspace();
    let path = w
        .upload("text.csv", b"id,cost\n001,10\n002,20\n", false)
        .unwrap();
    w.state["options"] = json!({"text.csv":{"column_types":{"id":"text"}}});
    w.select(vec![json!(path)]).unwrap();
    call(&mut w, "POST", "pipeline/run", json!({}));
    assert_eq!(
        f.workspace().table().page(&V::Null).unwrap()["rows"][0]["id"],
        "001"
    );
}
#[test]
fn filters_evidence_and_cross_chat_followup() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let path=w.upload("sales.csv",b"region,category,order_date,amount\nEast,A,2025-01-01,10\nEast,B,2025-01-02,\nEast,C,2025-02-01,100\nWest,D,2025-01-03,40\n",false).unwrap();
    w.select(vec![json!(path)]).unwrap();
    let a = call(
        &mut w,
        "POST",
        "ask",
        json!({"question":"January East","plan":{"metrics":["sum_amount"],"by":["region"],"where":{"region":["East"]},"date_to":"2025-01-31"}}),
    );
    assert_eq!(a["evidence"]["matched_rows"], 2);
    assert_eq!(a["evidence"]["filtered_rows"], 2);
    assert_eq!(a["evidence"]["missing_inputs"]["sum_amount"], 1);
    let b = call(
        &mut w,
        "POST",
        "ask",
        json!({"question":"break down by category","reference_chats":[a["conversation_id"]],"reference_files":[{"name":"notes.md","text":"private text"}]}),
    );
    assert_eq!(b["plan"]["by"], json!(["category"]));
    assert_eq!(b["result_rows"], 2);
    let history = call(&mut w, "GET", "sessions", V::Null);
    assert_eq!(
        history["sessions"][1]["attachments"][0]["name"],
        "January East"
    );
    assert!(!history.to_string().contains("private text"));
}

#[test]
fn validate_and_force_and_reopen_multiple_tables() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let first = w
        .upload("orders-east.csv", b"region,amount\nW,5\nW,5\nE,10\n", false)
        .unwrap();
    let second = w
        .upload("orders east.csv", b"region,expense\nW,7\nE,4\n", false)
        .unwrap();
    w.select(vec![json!(first), json!(second)]).unwrap();
    assert_eq!(w.status()["candidate_joins"][0]["left_key"], "region");
    let a = call(
        &mut w,
        "POST",
        "ask",
        json!({"question":"total amount by region"}),
    );
    let b = call(
        &mut w,
        "POST",
        "ask",
        json!({"question":"top 1","conversation_id":a["conversation_id"]}),
    );
    assert_eq!(b["records"].as_array().unwrap().len(), 1);
    call(
        &mut w,
        "PUT",
        "table/active",
        json!({"table_name":"orders_east_2"}),
    );
    assert!(w
        .ask(
            &json!({"question":"top 1","conversation_id":a["conversation_id"]}),
            true
        )
        .is_err());
    let run = call(&mut w, "POST", "pipeline/run", json!({}));
    assert_eq!(run["rows"], 5);
    assert_eq!(run["validation_counts"]["warned"], 1);
    let mut w = f.workspace();
    assert_eq!(w.table().name, "orders_east_2");
    assert_eq!(w.status()["snapshot_id"], run["version_id"]);
    let invalid = w
        .upload("empty.csv", b"region,amount\nW,\nE,\n", false)
        .unwrap();
    w.select(vec![json!(invalid)]).unwrap();
    assert!(call(&mut w, "GET", "pipeline/validation", V::Null)["ok"].is_null());
    let failed = call(&mut w, "POST", "pipeline/run", json!({}));
    assert_eq!(failed["ok"], false);
    assert!(failed["version_id"].is_null());
    let forced = call(&mut w, "POST", "pipeline/run", json!({"force":true}));
    assert!(forced["version_id"].is_string());
    assert_eq!(forced["validation"]["forced"], true);
}
#[test]
fn compound_studio_steps_and_persistent_models() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let file = w
        .upload(
            "study.csv",
            b"x,y\n1,5\n2,7\n3,9\n4,11\n5,13\n6,15\n,17\n",
            false,
        )
        .unwrap();
    w.select(vec![json!(file)]).unwrap();
    let r = studio::run(
        &mut w,
        &json!({"view":"pipelines","use_active":true,"actions":[
        {"op":"fill","column":"x","value":7},{"op":"square","column":"x","name":"squared"},
        {"op":"aggregate","plan":{"metrics":["sum_squared"]}}]}),
    )
    .unwrap();
    assert_eq!(r["table"]["data"][0][0], 140.0);
    assert_eq!(w.table().cols.len(), 2);
    let r = studio::run(
        &mut w,
        &json!({"view":"data","use_active":true,"question":"train regression y from x"}),
    )
    .unwrap();
    assert_eq!(r["model"]["slope"], 2.);
    assert_eq!(r["model"]["rmse"], 0.);
    w.save().unwrap();
    let r = studio::run(
        &mut f.workspace(),
        &json!({"view":"data","use_active":true,"question":"Show experiments"}),
    )
    .unwrap();
    assert_eq!(r["total"], 1);
    assert!(studio::run(
        &mut w,
        &json!({"view":"pipelines","use_active":true,"actions":[{"op":"unknown"}]})
    )
    .is_err());
}

#[test]
fn legacy_zip_with_active_parquet_and_pipeline_history() {
    use parquet::{
        data_type::Int64Type, file::writer::SerializedFileWriter,
        schema::parser::parse_message_type,
    };
    use zip::{write::SimpleFileOptions, ZipWriter};
    let schema = parse_message_type("message orders { REQUIRED INT64 amount; }").unwrap();
    let mut data = vec![];
    let mut writer =
        SerializedFileWriter::new(&mut data, Arc::new(schema), Default::default()).unwrap();
    let mut group = writer.next_row_group().unwrap();
    let mut col = group.next_column().unwrap().unwrap();
    col.typed::<Int64Type>()
        .write_batch(&[15, 25], None, None)
        .unwrap();
    col.close().unwrap();
    group.close().unwrap();
    writer.close().unwrap();
    let mut zip = ZipWriter::new(std::io::Cursor::new(vec![]));
    let key = "20260102T154501";
    let journal = json!({"version":1,"dataset":{"active_snapshot_id":key,"active_table_name":"orders"},
        "pipeline_runs":[{"id":"prior-run","snapshot_id":key}]});
    let manifest = json!({"version_id":key,"tables":[{"table":"orders","file":"orders.parquet","columns":1,"rows":2}],"validation":{"ok":true}});
    for (file, bytes) in [
        (
            "workspace.json".to_owned(),
            serde_json::to_vec(&journal).unwrap(),
        ),
        (
            format!("snapshots/{key}/manifest.json"),
            serde_json::to_vec(&manifest).unwrap(),
        ),
        (format!("snapshots/{key}/orders.parquet"), data),
    ] {
        zip.start_file(file, SimpleFileOptions::default()).unwrap();
        zip.write_all(&bytes).unwrap();
    }
    let f = Fixture::new();
    let mut w = f.workspace();
    w.route(
        "POST",
        "workspace/restore",
        &V::Null,
        &V::Null,
        vec![("old.zip".into(), zip.finish().unwrap().into_inner())],
        &Grants::default(),
    )
    .unwrap();
    let mut restored = f.workspace();
    assert_eq!(restored.table().name, "orders");
    assert_eq!(restored.state["runs"][0]["id"], "prior-run");
    assert_eq!(
        call(&mut restored, "GET", "snapshots", V::Null)["snapshots"][0]["id"],
        key
    );
    assert_eq!(
        call(
            &mut restored,
            "POST",
            "ask",
            json!({"question":"total amount"})
        )["records"][0]["sum_amount"],
        40.0
    );
    let data = restored
        .route(
            "GET",
            "export/data-bundle",
            &V::Null,
            &V::Null,
            vec![],
            &Grants::default(),
        )
        .unwrap()
        .1;
    let bundle = zip::ZipArchive::new(std::io::Cursor::new(data)).unwrap();
    assert_eq!(bundle.len(), 2);
    assert!(bundle.file_names().any(|n| n == "result.csv"));
}
#[test]
fn import_job_cancel_failure_and_commit() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let start = |w: &Workspace, bytes: &[u8]| {
        jobs::Job::start(
            w,
            "jobs/import",
            json!({}),
            vec![("orders.csv".into(), bytes.to_owned())],
        )
        .unwrap()
    };
    let poll = |job: &mut jobs::Job, w: &mut Workspace| {
        for _ in 0..500 {
            let result = job.poll(w, false);
            if result["status"] != "running" {
                return result;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        panic!("job did not finish")
    };
    let bytes = b"item,amount\nA,3\nB,5\n";
    let mut cancelled = start(&w, bytes);
    assert_eq!(cancelled.poll(&mut w, true)["status"], "cancelled");
    assert_eq!(cancelled.poll(&mut w, false)["status"], "cancelled");
    assert_eq!(
        poll(&mut start(&w, b"a,b\n1,2,3\n"), &mut w)["status"],
        "failed"
    );
    assert!(!w.root.join("data/raw/orders.csv").exists());
    assert_eq!(w.table().name, "education_students");
    let imported = poll(&mut start(&w, bytes), &mut w);
    assert_eq!(imported["status"], "completed", "{imported}");
    assert_eq!(f.workspace().table().name, "orders");
}

#[test]
fn yaml_pipeline_renames_and_checks_values() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let path = w
        .upload("orders.csv", b"Region,Amount\nWest,3\nEast,10\n", false)
        .unwrap();
    w.select(vec![json!(path)]).unwrap();
    let cleaning = r#"
version: 1
sources:
  orders:
    table: sales
    columns:
      - {source: Amount, clean: total, type: number}
"#;
    let validation = r#"
version: 1
tables:
  sales:
    rules:
      - {id: over_five, type: expression, expr: 'total > 5', expect_violations: 1}
"#;
    let result = w
        .pipeline(&json!({"cleaning_yaml":cleaning,"validation_yaml":validation}))
        .unwrap();
    assert_eq!(result["ok"], true, "{result}");
    assert_eq!(w.table().name, "sales");
    assert!(w.table().index("total").is_ok());
    let reports = result.to_string();
    assert!(reports.contains("over_five"), "{result}");
}

#[test]
fn mlflow_file_store_survives_workspace_restart() {
    let f = Fixture::new();
    let w = f.workspace();
    let run = ml::log(
        &w,
        &json!({"experiment":"Test regression","model":"linear",
        "params":{"dataset":"sample"},"metrics":{"rmse":0.25}}),
    )
    .unwrap();
    let root = w.root.join("mlruns/0").join(string(&run["run_id"]));
    let metric = fs::read_to_string(root.join("metrics/rmse")).unwrap();
    assert!(metric.ends_with(" 0.25 0\n"));
    assert_eq!(
        fs::read_to_string(root.join("params/dataset")).unwrap(),
        "sample"
    );
    drop(w);
    let list = ml::runs(&f.workspace()).unwrap();
    assert_eq!(list["table"]["data"][0][0], run["run_id"]);
}

#[test]
fn registry_versions_aliases_scoring_and_backup() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let path = w
        .upload(
            "training.csv",
            b"x,y\n1,8\n2,11\n3,14\n4,17\n5,20\n6,23\n",
            false,
        )
        .unwrap();
    w.select(vec![json!(path)]).unwrap();
    let table = w.table().clone();
    let train = workflow::run(
        &mut w,
        table.clone(),
        &json!([{"op":"regression","x":"x","y":"y"}]),
    )
    .unwrap();
    let run = &train["run"]["run_id"];
    for expected in [1, 2] {
        let registered = registry::execute(
            &w,
            &table,
            &json!({"action":"register","name":"test-model","run_id":run}),
        )
        .unwrap();
        assert_eq!(registered["version"]["version"], expected);
    }
    registry::execute(
        &w,
        &table,
        &json!({"action":"stage","name":"test-model","version":1,"stage":"Production"}),
    )
    .unwrap();
    registry::execute(
        &w,
        &table,
        &json!({"action":"alias","name":"test-model","version":1,"alias":"champion"}),
    )
    .unwrap();
    assert!(registry::execute(
        &w,
        &table,
        &json!({"action":"predict","uri":"models:/../latest"})
    )
    .is_err());
    let backup = w
        .route(
            "GET",
            "workspace/backup",
            &V::Null,
            &V::Null,
            vec![],
            &Grants::default(),
        )
        .unwrap()
        .1;
    let restore = Fixture::new();
    let mut w = restore.workspace();
    w.route(
        "POST",
        "workspace/restore",
        &V::Null,
        &V::Null,
        vec![("backup.zip".into(), backup)],
        &Grants::default(),
    )
    .unwrap();
    let result = registry::execute(
        &w,
        w.table(),
        &json!({"action":"predict","uri":"models:/test-model@champion"}),
    )
    .unwrap();
    assert_eq!(result["run_id"], *run);
    assert_eq!(result["table"]["data"][5][1], 23.0);
    assert_eq!(
        registry::execute(&w, w.table(), &json!({"action":"list"})).unwrap()["total"],
        2
    );
}

#[test]
fn saved_studio_workflow_revisions_replay() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let path = w
        .upload(
            "training.csv",
            b"x,y\n1,8\n2,11\n3,14\n4,17\n5,20\n6,23\n",
            false,
        )
        .unwrap();
    w.select(vec![json!(path)]).unwrap();
    let base = call(
        &mut w,
        "POST",
        "studio/projects",
        json!({"action":"save","table":"training","name":"Features",
        "actions":[{"op":"multiply","column":"x","other":"y","name":"xy"},{"op":"rename","column":"y","name":"response"}]}),
    );
    let id = &base["id"];
    call(
        &mut w,
        "POST",
        "studio/projects",
        json!({"action":"save","id":id,"table":"training","name":"Features",
        "actions":[{"op":"standardize","column":"x","name":"normalized"}]}),
    );
    call(
        &mut w,
        "POST",
        "studio/projects",
        json!({"action":"undo","id":id}),
    );
    let mut w = f.workspace();
    let run = projects::execute(&mut w, &json!({"action":"run","id":id})).unwrap();
    assert_eq!(run["table"]["columns"], json!(["x", "response", "xy"]));
    assert_eq!(run["table"]["data"][5][2], 138.0);
    call(
        &mut w,
        "POST",
        "studio/projects",
        json!({"action":"redo","id":id}),
    );
    let run = projects::execute(&mut w, &json!({"action":"run","id":id})).unwrap();
    assert_eq!(run["table"]["columns"][2], "normalized");
}

#[test]
fn legacy_studio_manifest_imports_portable_data() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let folder = f.0.join("legacy");
    let project = folder.join("project");
    fs::create_dir_all(project.join("datasets")).unwrap();
    fs::write(project.join("datasets/clean.csv"), b"x,y\n1,3\n2,6\n").unwrap();
    let manifest = json!({"name":"Legacy review","team_state":{"active_dataset_id":"good","datasets":{
        "good":{"data_format":"csv","data_path":"datasets\\clean.csv","transform":{"kind":"sql_query"}},
        "old":{"data_format":"pickle","data_path":"datasets/never-open.pkl","transform":{"kind":"python_function"}}
    }}});
    fs::write(
        project.join("manifest.json"),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    w.folder = Some(folder);
    let mut job = jobs::Job::start(
        &w,
        "jobs/studio-legacy",
        json!({"path":"folder/project/manifest.json"}),
        vec![],
    )
    .unwrap();
    for _ in 0..500 {
        let result = job.poll(&mut w, false);
        if result["status"] == "running" {
            std::thread::sleep(std::time::Duration::from_millis(10));
        } else {
            assert_eq!(result["status"], "completed", "{result}");
            assert_eq!(result["result"]["paths"].as_array().unwrap().len(), 1);
            assert!(result.to_string().contains("Export this dataset"));
            assert_eq!(w.table().name, "clean");
            return;
        }
    }
    panic!("Legacy project import did not finish");
}

#[test]
#[ignore = "Requires standalone H2O on CIPHER_H2O_URL"]
fn live_h2o_studio() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let csv = (1..=80).fold("x,y\n".to_string(), |mut csv, x| {
        csv.push_str(&format!("{x},{}\n", 3 * x + 5));
        csv
    });
    let path = w.upload("training.csv", csv.as_bytes(), false).unwrap();
    w.select(vec![json!(path)]).unwrap();
    let result = studio::run(&mut w, &json!({"view":"data","use_active":true,
        "automl":{"target":"y","include_algos":["GLM"],"nfolds":3,"max_models":1,"max_seconds":30}})).unwrap();
    assert_eq!(result["total"], 1, "{result}");
    assert!(!string(&result["model"]).is_empty());
    let question = format!("h2o predict {}", string(&result["model"]));
    let scored = studio::run(
        &mut w,
        &json!({"view":"data","use_active":true,"question":question}),
    )
    .unwrap();
    assert_eq!(scored["total"], 80, "{scored}");
    assert_eq!(scored["table"]["data"].as_array().unwrap().len(), 80);
    assert!((scored["table"]["data"][0][0].as_f64().unwrap() - 8.0).abs() < 2.0);
    assert_eq!(ml::runs(&w).unwrap()["total"], 1);
    let run = &result["run"]["run_id"];
    let input = w.table().clone();
    registry::execute(
        &w,
        &input,
        &json!({"action":"register","name":"h2o-qa","run_id":run}),
    )
    .unwrap();
    let scored = registry::execute(
        &w,
        &input,
        &json!({"action":"predict","uri":"models:/h2o-qa/1"}),
    )
    .unwrap();
    assert_eq!(scored["total"], 80);
}

#[test]
#[ignore = "Requires actual Ollama with a local instruction model on OLLAMA_HOST"]
fn live_ollama_studio_workflow() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let path = w
        .upload("measurements.csv", b"amount,cost\n3,4\n1,2\n2,3\n", false)
        .unwrap();
    w.select(vec![json!(path)]).unwrap();
    let model = env::var("OLLAMA_MODEL").expect("Configure an Ollama model");
    let result = studio::run(&mut w, &json!({"view":"data","use_active":true,"provider":"Ollama","model":model,
        "question":"workflow Sort by amount in ascending order, then make a scatter chart with amount as x and cost as y."})).unwrap();
    assert_eq!(result["planner"]["model"], model, "{result}");
    assert_eq!(result["chart"]["data"][0]["x"], json!([1.0, 2.0, 3.0]));
    assert!(w.quota().unwrap()["used"].as_u64().unwrap() > 0);
}
#[test]
#[ignore = "Requires a disposable PostgreSQL database on loopback"]
fn postgres_account_lifecycle() {
    let f = Fixture::new();
    let dsn = env::var("CIPHER_TEST_PG_DSN").unwrap();
    atomic(
        &f.0.join("postgres-auth.json"),
        &serde_json::to_vec(&json!({"dsn":dsn})).unwrap(),
    )
    .unwrap();
    let open = || auth::Accounts::new(&f.0, &f.0).unwrap();
    let mut auth = open();
    let mut body = json!({"email":format!("{}@example.test",id()),"password":id(),"remember":true});
    auth.handle("POST", "signup", &body).unwrap();
    let account = auth.current.clone();
    assert!(account.is_some());
    let mut resumed = open();
    assert_eq!(resumed.current, account);
    resumed.handle("POST", "logout", &V::Null).unwrap();
    assert!(open().current.is_none());
    assert!(resumed
        .handle(
            "POST",
            "password",
            &json!({"email":body["email"],"password":"wrong"})
        )
        .is_err());
    body["remember"] = json!(false);
    resumed.handle("POST", "password", &body).unwrap();
    assert_eq!(resumed.current, account);
    assert!(open().current.is_none());
}
#[test]
fn studio_uses_selected_source_and_read_only_sql() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let sample = studio::input(&w, &json!({"view":"sql"})).unwrap();
    assert!(sample["tables"].as_array().unwrap().len() > 1);
    let result=studio::run(&mut w,&json!({"view":"sql","question":"SELECT COUNT(*) FROM active_table WHERE sex='F'","use_active":true})).unwrap();
    assert_eq!(result["table"]["data"][0][0], 208);
    assert!(studio::run(&mut w,&json!({"view":"sql","question":"WITH tmp AS (SELECT 1) DELETE FROM active_table","use_active":true})).is_err());
    for (view, question) in [
        ("pipelines", "Clean missing and duplicate values."),
        ("explore", "Show the pattern of missing values."),
        ("data", "Count the rows and return the count in a table."),
    ] {
        let out = studio::run(&mut w, &json!({"view":view,"question":question})).unwrap();
        assert!(!out["table"]["data"].as_array().unwrap().is_empty());
    }
}
#[test]
fn named_source_and_feedback() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let a = call(
        &mut w,
        "POST",
        "ask",
        json!({"question":"how many females are there in dataset education_students","dataset_names":["education_students.csv"]}),
    );
    let rating = format!("sessions/{}/feedback", string(&a["id"]));
    call(&mut w, "PATCH", &rating, json!({"rating":"positive"}));
    let mut restored = f.workspace();
    assert_eq!(restored.turns()[0]["feedback"], "positive");
    assert_eq!(
        restored.turns()[0]["attachments"][0]["name"],
        "education_students.csv"
    );
    for fmt in ["json", "markdown", "csv", "html"] {
        let bytes = restored
            .route(
                "GET",
                &format!("export/{fmt}"),
                &V::Null,
                &V::Null,
                vec![],
                &Grants::default(),
            )
            .unwrap()
            .1;
        assert!(String::from_utf8(bytes).unwrap().contains("208"));
    }
}
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        Self(env::temp_dir().join(format!("cipher-{}", id())))
    }
    fn workspace(&self) -> Workspace {
        Workspace::open(self.0.join("account"), env!("CARGO_MANIFEST_DIR").into()).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn call(w: &mut Workspace, verb: &str, path: &str, b: V) -> V {
    let r = w
        .route(verb, path, &json!({}), &b, vec![], &Grants::default())
        .unwrap();
    if verb != "GET" {
        w.save().unwrap();
    }
    serde_json::from_slice(&r.1).unwrap()
}
#[test]
fn chat_keeps_replies_and_failures_in_order_across_restart() {
    let fixture = Fixture::new();
    let mut workspace = fixture.workspace();
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", server.server_addr());
    settings_connections::save(&mut workspace, "ollama", &json!({"url":endpoint})).unwrap();
    call(&mut workspace, "PUT", "settings/preferences", json!({"ai_provider":"ollama"}));
    let model = std::thread::spawn(move || {
        let mut info = server.recv_timeout(std::time::Duration::from_secs(10))
            .unwrap().expect("expected capability discovery");
        assert_eq!(info.url(), "/api/show");
        let body: V = serde_json::from_reader(info.as_reader()).unwrap();
        assert_eq!(body["model"], "test-local:4b");
        info.respond(tiny_http::Response::from_string(r#"{"thinking":{"values":["low","medium","high"]}}"#)).unwrap();
        for (index, reply) in [
            Some(json!({"reply":"Hello! How can I help?"})),
            Some(json!({"metrics":["row_count"],"by":["sex"]})),
            Some(json!({"decline":"Select a dataset with that column."})),
            None,
            Some(json!({"metrics":["row_count"],"by":["sex"],"order_by":"-row_count","limit":1})),
            Some(json!({"reply":"You can open the Datasets tab."})),
        ].into_iter().enumerate() {
            let mut request = server.recv_timeout(std::time::Duration::from_secs(10))
                .unwrap().expect("expected a model request");
            assert_eq!(request.url(), "/api/chat");
            let body: V = serde_json::from_reader(request.as_reader()).unwrap();
            assert!(string(&body["messages"][0]["content"]).contains(r#"{"reply":"your answer"}"#));
            match index {
                0 => {
                    assert_eq!(body["model"], "test-local:4b");
                    assert_eq!(body["think"], "high");
                }
                3 | 5 => {
                    assert_eq!(body["model"], "test-local:8b");
                    assert_eq!(body["think"], true);
                }
                _ => assert!(body["think"].is_null()),
            }
            let prompt: V = serde_json::from_str(string(&body["messages"][1]["content"])).unwrap();
            assert_eq!(prompt["question"], [
                "hello", "count by sex", "Calculate the missing column", "Where do I find my datasets?",
                "top 1", "Where do I find my datasets?",
            ][index]);
            if index == 4 {
                let history = prompt["history"].as_array().unwrap();
                assert!(history.iter().any(|turn| turn["plan"]["by"] == json!(["sex"])));
            }
            if index == 5 {
                let history = prompt["history"].as_array().unwrap();
                assert!(history.iter().any(|turn| turn["summary"] == "Hello! How can I help?"));
                assert!(history.iter().all(|turn| turn["question"] != "top 1" &&
                    turn["question"] != "Calculate the missing column"));
            }
            let response = match reply {
                Some(reply) => tiny_http::Response::from_string(
                    json!({"message":{"content":reply.to_string()},"prompt_eval_count":3,"eval_count":2}).to_string()
                ),
                None => tiny_http::Response::from_string("").with_status_code(503),
            };
            request.respond(response).unwrap();
        }
    });

    let options = workspace.route("GET", "chat-options/effort", &json!({"model":"test-local:4b"}),
        &V::Null, vec![], &Grants::default()).unwrap();
    let options: V = serde_json::from_slice(&options.1).unwrap();
    assert_eq!(options["efforts"], json!(["low","medium","high"]));
    let greeting = call(&mut workspace, "POST", "ask",
        json!({"chat":true,"question":"hello","provider":"Ollama","model":"test-local:4b","thinking_effort":"high"}));
    assert_eq!(greeting["summary"], "Hello! How can I help?");
    assert_eq!(greeting["ok"], true);
    assert!(greeting["plan"].is_null());
    let chat = greeting["conversation_id"].clone();
    let count = call(&mut workspace, "POST", "ask", json!({"chat":true,"question":"count by sex","conversation_id":chat}));
    assert!(count["figure"].is_object());
    let refusal = call(&mut workspace, "POST", "ask",
        json!({"chat":true,"question":"Calculate the missing column","conversation_id":chat}));
    assert_eq!(refusal["ok"], false);
    assert_eq!(refusal["refusal"], "Select a dataset with that column.");
    let failed = call(&mut workspace, "POST", "ask",
        json!({"chat":true,"question":"Where do I find my datasets?","conversation_id":chat,
            "provider":"Ollama","model":"test-local:8b","thinking_effort":true}));
    assert_eq!(failed["ok"], false);
    assert!(string(&failed["summary"]).contains("Ollama"));
    let top = call(&mut workspace, "POST", "ask", json!({"chat":true,"question":"top 1","conversation_id":chat}));
    assert_eq!(top["result_rows"], 1);

    let mut restored = fixture.workspace();
    let saved = call(&mut restored, "GET", "sessions", V::Null);
    let turns = saved["sessions"].as_array().unwrap();
    assert_eq!(turns.iter().map(|turn| string(&turn["question"])).collect::<Vec<_>>(),
        ["hello", "count by sex", "Calculate the missing column", "Where do I find my datasets?", "top 1"]);
    assert!(turns.iter().all(|turn| turn["conversation_id"] == chat));
    assert_eq!(turns[0]["summary"], greeting["summary"]);
    assert_eq!(turns[1]["result"]["plan"], count["plan"]);
    assert_eq!(turns[2]["status"], "needs-input");
    assert_eq!(turns[2]["summary"], refusal["summary"]);
    assert_eq!(turns[3]["status"], "needs-input");
    assert!(turns[0]["result"].is_null());
    assert!(turns[2]["result"].is_null());
    assert!(turns[3]["result"].is_null());

    let retry_route = format!("sessions/{}/retry", string(&failed["id"]));
    let retry = call(&mut restored, "POST", &retry_route, V::Null);
    assert_eq!(retry["ok"], true);
    assert_eq!(retry["id"], failed["id"]);
    assert_eq!(retry["summary"], "You can open the Datasets tab.");
    let saved = call(&mut restored, "GET", "sessions", V::Null);
    assert_eq!(saved["sessions"].as_array().unwrap().len(), 5);
    assert_eq!(saved["sessions"][3]["summary"], retry["summary"]);
    assert_eq!(saved["sessions"][3]["status"], "ready");
    assert_eq!(saved["sessions"][4]["id"], top["id"]);

    let branch = call(&mut restored, "POST", &format!("chats/{}/branch", string(&chat)), V::Null);
    let saved = call(&mut restored, "GET", "sessions", V::Null);
    let copy = saved["sessions"].as_array().unwrap().iter()
        .find(|turn| turn["conversation_id"] == branch["id"]).unwrap();
    assert!(copy["result"].is_null());
    assert_eq!(copy["summary"], greeting["summary"]);
    model.join().unwrap();
}

#[test]
fn conversation_survives_restart_and_branches() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let a = call(&mut w, "POST", "ask", json!({"question":"count by sex"}));
    let chat = format!("chats/{}", string(&a["conversation_id"]));
    call(
        &mut w,
        "PATCH",
        &chat,
        json!({"title":"Study","pinned":true}),
    );
    let mut w = f.workspace();
    let branch = call(&mut w, "POST", &format!("{chat}/branch"), V::Null);
    assert_ne!(branch["id"], a["conversation_id"]);
    call(&mut w, "DELETE", &chat, V::Null);
    let saved = call(&mut w, "GET", "sessions", V::Null);
    assert_eq!(saved["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(
        saved["sessions"][0]["result"]["records"][0]["row_count"],
        208
    );
    assert!(saved["sessions"][0].get("retry_context").is_none());
}
#[test]
fn immutable_source_and_snapshot() {
    let f = Fixture::new();
    let mut w = f.workspace();
    let file = b"key,amount\nA,1\nB,2\nB,2\n";
    let path = w.upload("events.csv", file, false).unwrap();
    w.select(vec![json!(path)]).unwrap();
    let partial = call(
        &mut w,
        "POST",
        "pipeline/run",
        json!({"stop_after":"clean"}),
    );
    assert_eq!(partial["validation"]["results"], json!([]));
    assert!(partial["snapshot_id"].is_null());
    let run = call(&mut w, "POST", "pipeline/run", json!({"deduplicate":true}));
    assert_eq!(run["dictionary"][0]["columns"][1]["distinct"], 2);
    assert_eq!(run["monitor"][0]["removed_rows"], 1);
    assert_eq!(w.table().rows.len(), 2);
    assert_eq!(fs::read(w.resolve(&path).unwrap()).unwrap(), file);
    assert_eq!(f.workspace().state["snapshot"], run["snapshot_id"]);
}
#[test]
fn joins_and_aggregates() {
    let a = Table::read("a.csv", b"id,cost\n1,10\n2,20\n", &V::Null).unwrap();
    let b = Table::read("b.tsv", b"key\tname\n1\tA\n1\tB\n3\tC\n", &V::Null).unwrap();
    let (stats, joined) = a
        .join(
            &b,
            &json!({"left_key":"id","right_key":"key","kind":"left"}),
            true,
        )
        .unwrap();
    assert_eq!(stats["unmatched_right"], 1);
    assert_eq!(joined.rows.len(), 3);
    assert_eq!(
        a.page(&json!({"sort_col":"cost","sort_dir":"desc","page_size":"1"}))
            .unwrap()["rows"][0]["cost"],
        20
    );
}
#[test]
fn blocked_paths_and_invalid_archive() {
    let f = Fixture::new();
    let mut w = f.workspace();
    for s in [
        "data/raw/../session.json",
        "folder/secret",
        "documents/CON.txt",
        "documents/..\\secret",
    ] {
        assert!(w.resolve(s).is_err())
    }
    assert!(w
        .route(
            "POST",
            "workspace/restore",
            &V::Null,
            &V::Null,
            vec![("bad.zip".into(), vec![1, 2])],
            &Grants::default()
        )
        .is_err());
    assert_eq!(w.table().rows.len(), 395);
}
#[test]
fn backup_round_trip() {
    let f = Fixture::new();
    let mut w = f.workspace();
    call(&mut w, "PUT", "preferences", json!({"theme":"light"}));
    let data = w
        .route(
            "GET",
            "workspace/backup",
            &V::Null,
            &V::Null,
            vec![],
            &Grants::default(),
        )
        .unwrap()
        .1;
    call(&mut w, "PUT", "preferences", json!({"theme":"dark"}));
    w.route(
        "POST",
        "workspace/restore",
        &V::Null,
        &V::Null,
        vec![("backup.zip".into(), data)],
        &Grants::default(),
    )
    .unwrap();
    assert_eq!(w.state["preferences"]["theme"], "light");
}
#[test]
fn legacy_workspace_is_copied_once() {
    let f = Fixture::new();
    let old = f.0.join("legacy");
    let root = f.0.join("account");
    let original = json!({"version":1,"dataset":{"source_paths":["data/raw/notes.csv"]},"turns":[{"id":"abc","question":"count rows"}],"preferences":{"theme":"light"}});
    atomic(
        &old.join("workspace.json"),
        &serde_json::to_vec(&original).unwrap(),
    )
    .unwrap();
    atomic(&old.join("uploads/notes.csv"), b"item,number\nred,4\n").unwrap();
    Workspace::migrate(&old, &root, Path::new(env!("CARGO_MANIFEST_DIR"))).unwrap();
    let w = f.workspace();
    assert_eq!(w.table().rows.len(), 1);
    assert_eq!(w.state["turns"][0]["conversation_id"], "abc");
    assert_eq!(
        load(&old.join("workspace.json"), V::Null).unwrap(),
        original
    );
}
