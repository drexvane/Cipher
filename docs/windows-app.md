# Cipher for Windows

Extract the Windows ZIP, keep the extracted folder together, and open
`Cipher.exe`. The app uses Microsoft's Edge WebView2 Runtime. Its analytics
server runs on a temporary loopback port and stops when you close the window.
Uploads, snapshots, questions, generated reports and theme preferences are
stored under `%LOCALAPPDATA%\Cipher\workspaces`.

Open **Datasets** for searchable, sortable tables and the column
dictionary. With several files open, choose **Analyze this table** to scope the
next question to the selected table. Possible relationships show observed sample
overlap and flag repeated keys that could multiply rows.

Use **Workspace → Snapshots** to reopen a validated version. Cipher reopens your
last dataset and conversation when you start it again. Answers can be exported
as CSV, Markdown, HTML, or JSON. JSON includes the complete answer table and its
query plan. Clearing sessions removes saved questions and report exports from
that workspace.

Use **Analysis** to build a calculation or refresh a saved analysis against the
active table. Preview and apply joins in **Datasets** and review storage in
**Workspace**.
An answer's **How this was calculated** panel explains filter and display limits.
JSON, Markdown and HTML include those details. **CSV with calculation details**
downloads a ZIP containing the data and its accompanying JSON.

Open **Pipelines** to inspect the active inputs and recorded join details, run
cleaning and validation in the background, or review recent runs and open their
snapshots. Dataset profiles show missing and distinct counts and numeric ranges
for the rows inspected. Large tables are profiled over up to 20,000 rows per
column page, and the view reports the number inspected.

Open **Studio** for visual pipelines, exploratory analysis, spreadsheet and SQL
assistants, and model training. Run `Install-Studio.ps1` from the Cipher folder
to set up its separate runtime. See the [Cipher Studio guide](studio.md) and
[MIT notice and source attribution](../licenses/provenance.md).

**Review import** lets you pick one worksheet per Excel file and set column types
before importing. Imports and validation run in the background. Cancellation
stops publication at the next checkpoint, so an existing snapshot stays usable.
Workspace storage protects active inputs and pinned baselines from deletion.
Restoring a backup replaces the current workspace, so back it up first if you
want to keep its contents. Backups contain your uploaded data and reports.

To build from source on Windows with Python 3.12, run these from the project root:

```powershell
python -m pip install -e ".[api,desktop,agent]"
./scripts/build-windows.ps1 -Zip
```

The build writes `dist/Cipher/Cipher.exe` and `dist/Cipher-Windows.zip`.
With Inno Setup 6 available, add `-Installer -Version 0.2.0` to build a per-user
installer and a versioned ZIP. The installer adds a Start menu entry and leaves
workspace data in the user's data folder. A Git tag such as `v0.2.0` triggers
the release workflow to prepare those files and generated release notes as a
draft for review.
For development, run `python desktop.py`. You can use
`DTP_AGENT_PROVIDER=keyword` for bundled examples without model credentials.

To serve the same interface in a browser, run `python launch.py`. For a
standalone static distribution, run `python scripts/build-web.py` and serve
`dist/web`. Its `config.js` controls the API base URL. With Cipher's own API,
serve the UI and proxy `/api/` on the same origin.

For shared browser access, run a single API worker behind an HTTPS reverse proxy.
Preserve the public host and configure Uvicorn to trust forwarded protocol
headers only from that proxy. Set `CIPHER_WORKSPACE_USERS` to a secret JSON
object mapping usernames to strong, unique passwords, and set
`CIPHER_WORKSPACE_DIR` to the persistent workspace directory. Each signed-in
user has private uploads, snapshots and conversation history. Back up the
workspace directory to retain those records when moving the server.
