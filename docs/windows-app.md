# Cipher for Windows

Extract the Windows ZIP, keep the extracted folder together, and open
`Cipher.exe`. The app uses Microsoft's Edge WebView2 Runtime. Its analytics
server runs on a temporary loopback port and stops when you close the window.
Uploads, snapshots, questions, generated reports and theme preferences are
stored under `%LOCALAPPDATA%\Cipher\workspaces`.

Open **Workspace → Browse data** for searchable, sortable tables and the column
dictionary. With several files open, choose **Analyze this table** to scope the
next question to the selected table. Possible relationships show observed sample
overlap and flag repeated keys that could multiply rows.

Use **Workspace → Snapshots** to reopen a validated version. Cipher reopens your
last dataset and conversation when you start it again. Answers can be exported
as CSV, Markdown, HTML, or JSON. JSON includes the complete answer table and its
query plan. Clearing sessions removes saved questions and report exports from
that workspace.

To build from source on Windows with Python 3.12, run these from the project root:

```powershell
python -m pip install -e ".[api,desktop,agent]"
./scripts/build-windows.ps1 -Zip
```

The build writes `dist/Cipher/Cipher.exe` and `dist/Cipher-Windows.zip`.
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
