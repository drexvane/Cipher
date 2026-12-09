# Cipher Studio

Open **Studio** in Cipher for Windows to use the four in-app dashboards.
The portable Windows bundle includes `Install-Studio.ps1`, which installs
an isolated Python 3.12 environment in `%LOCALAPPDATA%\Cipher\studio-runtime`.
Run it once from the extracted Cipher folder. From a source checkout, run
`./scripts/install-studio.ps1` instead.

The Studio tab contains four dashboards. Select a dashboard, choose its sample or
the active Cipher table, and enter a request. Previewing a source does not need
model credentials. **Model settings** selects Ollama, OpenAI, or NVIDIA. NVIDIA
defaults to Nemotron 3 Ultra and accepts a key in the dashboard or via
`NVIDIA_API_KEY`. With Ollama, use
an installed tool-capable model such as `qwen3:4b`. With OpenAI or NVIDIA,
running a request may send selected input to that provider.

| Dashboard | Working with the results |
| --- | --- |
| Pipeline Studio | Compose and edit workflow steps, run the supervisor and specialists, and inspect the agent sequence, output rows, and figures. |
| Data Explorer | Inspect column types and missing counts, then request statistics, missing-value plots, correlations, or a profiling report. |
| Data Analyst | Preview input rows, describe a spreadsheet transformation, and inspect the returned data, Python code, or chart. |
| SQL Analyst | Browse Northwind table names or query a read-only copy of the active table. Inspect the generated SQL, returned rows, and charts. |

Runs execute as cancellable Cipher jobs. The selected dashboard retains results
while switching tabs in the same page. Result tables preview up to 200 rows.
Use **Edit request** to revise a previous run. For your own spreadsheets, import
the file in Datasets and select **Active Cipher table** as the Studio source.

Pipeline Studio routes work across loading, cleaning, wrangling, visualization,
exploration, feature engineering, SQL, workflow planning, H2O AutoML, model
evaluation, and MLflow tools. H2O requires 64-bit Java 17. Set `JAVA_HOME` or
extract a JDK under `%LOCALAPPDATA%\Cipher\studio-runtime\java`.

The code, example notebooks, and data are in `studio/`. For notebooks, use the
Studio interpreter and start from the `studio/` directory so local `data/`
paths resolve. From a source checkout, an existing local Studio environment can
be selected by setting `CIPHER_STUDIO_PYTHON` to its absolute interpreter path.
Set `CIPHER_ENABLE_STUDIO=1` to enable agent runs from a local browser-based
Cipher session. Shared browser deployments keep Studio agent execution local to the
desktop app.

[Third-party attribution and MIT notice](../licenses/provenance.md)
