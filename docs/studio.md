# Cipher Studio

Open **Studio** in Cipher for Windows to launch the four local workspaces.
The portable Windows bundle includes `Install-Studio.ps1`, which installs
an isolated Python 3.12 environment in `%LOCALAPPDATA%\Cipher\studio-runtime`.
Run it once from the extracted Cipher folder. From a source checkout, run
`./scripts/install-studio.ps1` instead.

| Workspace | What you can do |
| --- | --- |
| Pipeline Studio | Build a visual pipeline, inspect input and output lineage, review and edit steps, rerun code, compare versions, save and reopen projects, and export reproducible scripts. |
| Data Explorer | Profile columns, explore missing data, build correlation funnels and charts, and generate interactive Sweetviz and D-Tale reports. |
| Data Analyst | Ask questions about CSV and Excel data. Load, clean, reshape, merge, and visualize tables using the spreadsheet analyst. |
| SQL Analyst | Query the bundled Northwind example or a shared Cipher table. Review generated SQL, results, and downloadable tables. Pipeline Studio also accepts SQLAlchemy connection URLs. |

Pipeline Studio routes work across loading, cleaning, wrangling, visualization,
exploration, feature engineering, SQL, workflow planning, H2O AutoML, model
evaluation, and MLflow tools. It supports OpenAI or a locally running Ollama
model. The other three workspaces use OpenAI for model-backed questions.
Manual Pipeline Studio steps and dataset previews can run without model
credentials. H2O AutoML uses the open-source H2O 3.46 package and needs a 64-bit Java 17 runtime.
Set `JAVA_HOME` to a Java 17 installation before starting Cipher, or extract an
[OpenJDK 17 ZIP](https://learn.microsoft.com/en-us/java/openjdk/download#openjdk-17)
under `%LOCALAPPDATA%\Cipher\studio-runtime\java` so there is a `jdk-17…\bin\java.exe`
inside that folder. MLflow tracking can use its local SQLite store or a configured tracking server.

To start with data already loaded in Cipher, select **Share the active table
with Studio**, prepare a workspace, and open its link. Studio receives a local
copy. Select **Use the shared Cipher table** in Pipeline Studio, Data Explorer,
or Data Analyst. In SQL Analyst, choose **Shared Cipher table** as the
database. Studio projects and local artifacts are saved under the workspace’s
`studio` folder. Cipher’s existing backup command covers the core workspace.
Copy the Studio folder or use Studio’s project save and export controls to
retain Studio projects separately.

The code, example notebooks, and data are in `studio/`. For notebooks, use the
Studio interpreter and start from the `studio/` directory so local `data/`
paths resolve. From a source checkout, an existing local Studio environment can
be selected by setting `CIPHER_STUDIO_PYTHON` to its absolute interpreter path.
Set `CIPHER_ENABLE_STUDIO=1` to enable launches from a local browser-based
Cipher session. Shared browser deployments keep Studio launches local to the
desktop app.

[Third-party attribution and MIT notice](../licenses/provenance.md)
