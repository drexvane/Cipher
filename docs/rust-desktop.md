# Rust desktop

## Standalone Windows build

Run the following from the repository root with Rust 1.98 or later, the Windows
C++ build tools, and WebView2 installed.

```powershell
.\scripts\build-rust.ps1 -Test
node scripts/test-rust-desktop.mjs
.\dist\Cipher-Rust\Cipher.exe
```

Keep the distribution folder together. The script uses the Plotly bundle in
`dist/web` if available. Supply an offline copy with `-Plotly <path>` or let
the script fetch and check the pinned bundle. This target uses Rust for the
window, loopback API, accounts, workspace, queries and Studio. WebView2
renders the existing JavaScript and CSS interface. No Python installation,
interpreter, or Python worker is required to build or run this target.

The standalone build uses `%LOCALAPPDATA%\CipherRust`. It reads the original
local PostgreSQL configuration from `%LOCALAPPDATA%\Cipher\postgres-auth.json`
and shares the account and session database. With no configured account
service it starts a separate local workspace. After PostgreSQL sign-in, the
first open copies supported version 1 workspace data, including uploads,
documents, history, preferences and saved analyses. Edits in the two editions
do not sync. Keep the original installation and backup until migration is
verified. The importer reads version 1 ZIP backups, flat Parquet snapshots,
stored answer files and historical pipeline runs. Each table is limited to
50 MiB and the Parquet reader accepts up to ten million cells. The importer
checks row and column counts. It does not recalculate pandas content hashes.
If this edition already created a workspace, there is no second automatic
import. Restoring a backup replaces the active Rust workspace and retains
the previous directory as a sibling backup. Back up newer Rust edits first.

### Cipher Analyst

In Home, enter `profile dataset`, `profile column <column>`, or
`top values in <column>` to inspect the active table. These commands run locally
without a model. Profiles report their coverage of up to 512 evenly spaced
rows. Frequency reports omit blank cells and report any values skipped for length.

For exploratory prompts, enable **Use Cipher Analyst for local chat** in
**Settings → Chat model** and select a tool-capable Ollama model. Cipher Analyst
can call the dataset overview, column profile, and value frequency tools in one
bounded analysis run. The tools only read the active table.

### Studio, AutoML and custom rules

- In Studio’s Data Analyst, select the active table and enter `automl <target column>`.
  Start H2O with a Java runtime and set `CIPHER_H2O_URL` if its loopback address differs
  from `http://127.0.0.1:54321`. Cipher uploads the table to H2O, trains and ranks
  models, then records the leader’s metrics. The Rust client uses the H2O REST API.
  For numeric class labels, the Studio API accepts `automl.task: classification`.
  Enter `h2o predict <model ID>` to score the selected table with a model on the
  running H2O service.
- Enter `mlflow runs` to see saved runs. Cipher writes an MLflow FileStore under
  the workspace’s `mlruns` directory. Set `CIPHER_MLFLOW_SQLITE` to an existing
  MLflow database file to list its active runs in the same view. That connection
  is read-only and also lists model versions in that database when available.
- Cipher saves H2O binary artifacts and native linear models with their runs.
  Register a saved run with `mlflow register <run-id> <name>`. Use
  `mlflow models` to see versions, `mlflow inspect <name> <version>` for metadata,
  `mlflow alias <name> <version> champion` to set an alias, and
  `mlflow stage <name> <version> Production` to advance a stage. Score the selected
  table with `mlflow predict models:/<name>@champion` or
  `mlflow predict runs:/<run-id>/model`. H2O binary models require the H2O version
  used for training.
- For MLflow exports that include an ONNX flavor, Cipher scores the graph in
  Rust. The supported tabular input is one rank-two float32 tensor. Supply
  feature columns explicitly with `mlflow predict <uri> columns <col1,col2>`
  when the export has no named feature order. The model can include a pyfunc
  wrapper. Graphs that require Python, pickle, or separate ONNX weight files
  require a self-contained portable export.
- For remote artifacts, configure `CIPHER_MLFLOW_URL` and, when required,
  `CIPHER_MLFLOW_TOKEN` in the process environment. Cipher uses HTTPS or
  loopback HTTP and keeps authentication on that configured origin. Configure
  the MLflow server to proxy its object store. Cipher supports the following
  commands against that proxy.

  | Command | Result |
  | --- | --- |
  | `mlflow artifacts <run-id> [path]` | List files under a run |
  | `mlflow predict remote-runs:/<run-id>/model` | Score a remote run artifact |
  | `mlflow predict remote-models:/<name>@<alias>` | Resolve an alias and score its model |
  | `mlflow import remote-runs:/<run-id>/model` | Copy the portable artifact into a local run |
  | `mlflow publish <local-run-id> <remote-run-id>` | Upload a portable bundle into an existing remote run |

  To import from disk, point `CIPHER_MLFLOW_MODEL_ROOT` at a directory of
  portable MLflow bundles and enter `mlflow import local-model:/<subfolder>`.
  Use a server-side proxy for cloud object stores. Direct cloud SDK access is
  outside this client.
- Prefix a Studio request with `workflow` to ask the selected model to plan
  ordered transformations and a final analysis. Cipher validates the plan,
  attempts one correction after a rejected plan, and executes supported operations
  in Rust. For Ollama, set `OLLAMA_HOST` to the local server and select the installed
  model in Studio.
- Pipeline Studio can save and replay structured workflow revisions against
  an imported table. Open **Saved workflows** to edit the ordered steps or
  move between revisions. Supported steps include joins, concatenation,
  column renaming, mean or median imputation, interaction terms,
  standardization, one-hot encoding, profiling and saved-model scoring.
  A `sql` step can run a read-only SQLite `SELECT` over the current result
  as `active_table` and any named workspace tables listed in the step. Replay
  returns the row count and columns before and after each step.
- To recover portable data from a legacy Studio project, open a folder
  containing its `manifest.json`, then use **Import legacy project data** in
  Pipeline Studio. Cipher imports saved CSV and Parquet entries and reports data
  that needs an export. Recreate old Python drafts as supported structured steps.
- Under Pipelines, open **Custom YAML rules** and pick cleaning or validation files.
  The CLI accepts the same files through `--config` and `--rules`.

Set `CIPHER_H2O_URL`, `OLLAMA_HOST` and `OLLAMA_MODEL` before running the live
integration and desktop tests.

```powershell
cargo test --release live_h2o_studio -- --ignored
cargo test --release live_ollama_studio_workflow -- --ignored
$env:CIPHER_TEST_LIVE_OLLAMA = '1'
$env:CIPHER_TEST_LIVE_H2O = '1'
node scripts/test-rust-desktop.mjs
```

### Command line and packaging

The CLI and desktop use the same Rust library. The CLI stores its own
snapshots under the chosen versions directory. Its reports are JSON.

```powershell
.\dist\Cipher-Rust\cipher-cli.exe audit --raw data/sample_datasets
.\dist\Cipher-Rust\cipher-cli.exe pipeline --raw data/sample_datasets --versions build/demo --force
.\dist\Cipher-Rust\cipher-cli.exe ask --versions build/demo --table education_students "count by sex"
.\dist\Cipher-Rust\cipher-cli.exe --help
```

Use `-Zip` for a portable build and `-Installer` with Inno Setup 6 on PATH
for a separate per-user Windows installer. The installer uses its own app ID
and shortcut. It does not install PostgreSQL, Ollama, or a model.

### Studio

Use the active dataset with the Data Analyst or Pipeline Studio. Examples
for the education sample are `correlation between G1 and G3`, `scatter G1 vs G3`,
`train regression G3 from G1`, and `show experiments`. Linear regression uses
the first 80 percent of complete pairs to train and the rest to evaluate.
The workspace stores coefficients and RMSE for the latest 500 experiments.
The workflow planner can combine up to eight supported operations, including
filtering, filling missing values, sorting, creating squared features and
aggregation. Transformations in Studio operate on a copy.

Imports, pipeline runs and Studio expose progress and cancellation. Cancellation
discards staged output. A pending model request can finish in the background.

### Verification and limits

The automated suite covers table joins, counts, periods, ranking, feedback,
branching, persistence, backup, migration fixtures, snapshots, Studio samples
and read-only SQL. The Node 22+ smoke test runs the packaged WebView2 app
and CLI with temporary data and a local Ollama protocol fixture. Run the
optional account test against an empty disposable
PostgreSQL database on 127.0.0.1. Set `CIPHER_TEST_PG_DSN` in the environment.
The test creates tables and a temporary account in that database.

```powershell
cargo test --release --locked --lib postgres_account_lifecycle -- --ignored
node scripts/test-rust-desktop.mjs
```

Simple queries run locally. Other questions can use Ollama on port 11434.
Explicitly set `DTP_AGENT_PROVIDER` to `anthropic`, `openai` or `nvidia` for
cloud chat. Set the matching API key and `DTP_AGENT_MODEL`. External providers receive query
context including sample rows. Web search sends the question to a search service.
Live provider tests require separate credentials or a running model.

The Rust build is a migration preview. Keep the original tools for H2O AutoML,
MLflow, unrestricted Python agent workflows, Supabase sign-in, the standalone
Streamlit apps, domain-specific funnel analysis and custom YAML rule sets.
The CLI implements the eleven command names but uses CSV clean output,
Rust snapshots and JSON reports. It does not reproduce every original option
or output format. Tests against a real model, external account services and
production workspaces are separate from the fixture tests.
The production release workflow continues to package the compatibility build.

## Compatibility build

Launch `dist\Cipher\Cipher.exe` on Windows. Keep the whole distribution directory
together. The Rust executable selects the workspace and provider defaults,
starts the bundled `CipherRuntime.exe`, waits for it, and reports startup errors.
The runtime loads `cipher_core.dll` by absolute path. The DLL handles the native
window frame and dragging, workspace file discovery, and parsing and matching
category counts against real column values. DuckDB computes the results.

The runtime still embeds Python for WebView2 integration, account management,
FastAPI, analytics, models, and Studio. Web and standalone Python deployments
retain their original implementations. No workspace or database conversion
is required.

### Compatibility development on Windows

Use stable Rust and Python 3.12. From the repository root in PowerShell, install
the Python dependencies in a virtual environment and run the desktop script.

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install -e ".[api,desktop,dev]"
.\scripts\rust-desktop.ps1 Run -Compatibility
.\scripts\rust-desktop.ps1 Test -Compatibility
.\scripts\rust-desktop.ps1 Build -Compatibility
```

Close Cipher before rebuilding its distribution. The script also recognizes
a project-local Rust toolchain under `build/rust`. Use `-Python` to select a
specific interpreter. The test action runs Rust tests and the Python integration
suite against the release DLL. The build action packages the Rust executable,
DLL, and Python runtime. The existing `build-windows.ps1` script supports
`-Zip` and `-Installer` with the same layout.
