"""Run Cipher in a Windows WebView2 window with an embedded local server."""

from __future__ import annotations

import ctypes
import hashlib
import json
import os
import re
import socket
import subprocess
import sys
import traceback
from pathlib import Path
from threading import Thread
from time import monotonic, sleep
from urllib.parse import urlsplit
from webbrowser import open_new_tab
from ctypes import wintypes

def main() -> None:
    if sys.platform != "win32":
        raise SystemExit("Cipher Desktop requires Windows.")

    app_data = Path(os.environ["LOCALAPPDATA"]) / "Cipher"
    config_path = app_data / "auth.json"
    local_config = app_data / "postgres-auth.json"
    if local_config.is_file():
        config = json.loads(local_config.read_text(encoding="utf-8-sig"))
        os.environ.update({
            "CIPHER_POSTGRES_DSN": config["dsn"],
            "CIPHER_AUTH_ORIGIN": config["origin"],
            "CIPHER_MIGRATION_EMAIL": config.get("workspace_email", ""),
            "CIPHER_MIGRATION_WORKSPACE": config.get("workspace_id", ""),
            "CIPHER_MIGRATION_KEY": config.get("workspace_key", ""),
        })
        pg = app_data / "postgres"
        control = pg / "bin" / "pg_ctl.exe"
        command = [str(control), "-D", str(pg / "data")]
        subprocess_options = {
            "creationflags": subprocess.CREATE_NO_WINDOW,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
        }
        if subprocess.run(command + ["status"], timeout=10, **subprocess_options).returncode:
            started = subprocess.run(command + ["-l", str(pg / "postgres.log"), "-w", "-t", "15", "start"],
                                     timeout=20, **subprocess_options)
            if started.returncode:
                raise RuntimeError("Cipher could not start local PostgreSQL. See postgres/postgres.log.")
    elif config_path.is_file():
        try:
            config = json.loads(config_path.read_text(encoding="utf-8-sig"))
            settings = {
                "CIPHER_SUPABASE_URL": config["project_url"],
                "CIPHER_SUPABASE_PUBLISHABLE_KEY": config["publishable_key"],
                "CIPHER_AUTH_ORIGIN": config.get("origin", "http://127.0.0.1:48152"),
            }
            if not all(isinstance(value, str) and value.strip() for value in settings.values()):
                raise ValueError
        except (OSError, UnicodeError, ValueError, TypeError, KeyError, AttributeError) as exc:
            raise RuntimeError("Cipher could not read auth.json. Check its project URL, publishable key, and origin.") from exc
        for name, value in settings.items():
            os.environ.setdefault(name, value)
    from dtp import native
    if native.core is None:
        os.environ.setdefault("CIPHER_WORKSPACE_DIR", str(app_data / "workspaces"))
        os.environ.pop("CIPHER_WORKSPACE_USERS", None)
        os.environ.setdefault("DTP_AGENT_PROVIDER", "local")
        os.environ.setdefault("CIPHER_ENABLE_STUDIO", "1")
    import uvicorn
    import webview

    from dtp.api.account_auth import configured_auth
    from dtp.api.server import WEB_DIR, app
    from dtp.api.studio_runtime import stop_all
    from dtp.api.workspace_folders import grant_folder

    app.state.desktop_username = os.environ.get("USERNAME", "")
    auth = configured_auth()
    if auth and auth.kind == "postgres":
        auth.initialize()
    preferred_port = urlsplit(auth.origin).port if auth else 0
    # Give each frontend revision its own URL so an existing WebView cannot
    # reuse cached HTML that points to an older set of versioned assets.
    frontend_revision = hashlib.sha256((WEB_DIR / "index.html").read_bytes()).hexdigest()[:16]

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.GetWindowLongW.restype = wintypes.LONG
    user32.SetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.LONG]
    user32.SetWindowLongW.restype = wintypes.LONG
    user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int,
                                    ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
    user32.IsZoomed.argtypes = [wintypes.HWND]
    user32.IsZoomed.restype = wintypes.BOOL
    user32.MonitorFromRect.argtypes = [ctypes.POINTER(wintypes.RECT), wintypes.DWORD]
    user32.MonitorFromRect.restype = wintypes.HMONITOR

    class MonitorInfo(ctypes.Structure):
        _fields_ = [
            ("size", wintypes.DWORD), ("monitor", wintypes.RECT),
            ("work", wintypes.RECT), ("flags", wintypes.DWORD),
        ]

    user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(MonitorInfo)]
    user32.GetMonitorInfoW.restype = wintypes.BOOL
    user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
    user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
    user32.GetAsyncKeyState.restype = ctypes.c_short
    user32.ReleaseCapture.argtypes = []
    user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]

    comctl32 = ctypes.WinDLL("comctl32")
    subclass_proc = ctypes.WINFUNCTYPE(
        ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
        ctypes.c_size_t, ctypes.c_size_t,
    )
    comctl32.SetWindowSubclass.argtypes = [wintypes.HWND, subclass_proc, ctypes.c_size_t, ctypes.c_size_t]
    comctl32.SetWindowSubclass.restype = wintypes.BOOL
    comctl32.RemoveWindowSubclass.argtypes = [wintypes.HWND, subclass_proc, ctypes.c_size_t]
    comctl32.DefSubclassProc.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    comctl32.DefSubclassProc.restype = ctypes.c_ssize_t

    @subclass_proc
    def fit_title_bar(hwnd, message, wparam, lparam, subclass_id, _ref_data):
        if message == 0x0083 and lparam:  # WM_NCCALCSIZE
            # RECT or the first rectangle of NCCALCSIZE_PARAMS, depending on wparam.
            client = ctypes.cast(lparam, ctypes.POINTER(wintypes.RECT)).contents
            top = client.top
            result = comctl32.DefSubclassProc(hwnd, message, wparam, lparam)
            if user32.IsZoomed(hwnd):
                monitor = user32.MonitorFromRect(ctypes.byref(client), 2)  # MONITOR_DEFAULTTONEAREST
                metrics = MonitorInfo(size=ctypes.sizeof(MonitorInfo))
                if not user32.GetMonitorInfoW(monitor, ctypes.byref(metrics)):
                    return result
                top = max(top, metrics.work.top)
            # Extend the title bar to the top, keeping the system's other resize insets.
            client.top = top
            return 0
        if message == 0x0082:  # WM_NCDESTROY
            comctl32.RemoveWindowSubclass(hwnd, fit_title_bar, subclass_id)
        return comctl32.DefSubclassProc(hwnd, message, wparam, lparam)

    def create_cipher_window(chat_id: str | None = None) -> None:
        url = f"http://127.0.0.1:{port}/?ui={frontend_revision}"
        if chat_id:
            url += f"&chat={chat_id}"

        def choose_workspace_folder():
            if window.get_current_url() != url:
                return None
            selected = window.create_file_dialog(webview.FileDialog.FOLDER)
            return grant_folder(Path(selected[0])) if selected else None

        def open_chat_window(selected_chat: str) -> bool:
            if window.get_current_url() != url or not isinstance(selected_chat, str) or not re.fullmatch(r"[0-9a-f]{32}", selected_chat):
                return False
            create_cipher_window(selected_chat)
            return True

        def open_account_browser(flow_id: str) -> bool:
            if (auth is None or window.get_current_url() != url or not isinstance(flow_id, str) or
                    not re.fullmatch(r"[A-Za-z0-9_-]{43}", flow_id)):
                return False
            return open_new_tab(f"{auth.origin}/api/auth/browser/{flow_id}")

        def claim_existing_workspace(email: str) -> str:
            if (auth and auth.kind == "postgres" and window.get_current_url() == url and
                    email == auth.migration_email):
                return auth.migration_key
            return ""

        def keep_resize_border() -> None:
            hwnd = window.native.Handle.ToInt64()
            if native.core is not None:
                native.core.install_frame.argtypes = [wintypes.HWND]
                if native.core.install_frame(hwnd):
                    return
            # Keep the native frame styles so Windows maximizes to the monitor's work area.
            style_index = -16  # GWL_STYLE
            overlapped_window = 0x00CF0000  # WS_OVERLAPPEDWINDOW
            user32.SetWindowLongW(hwnd, style_index, user32.GetWindowLongW(hwnd, style_index) | overlapped_window)
            comctl32.SetWindowSubclass(hwnd, fit_title_bar, 1, 0)
            frame_changed = 0x0020 | 0x0010 | 0x0004 | 0x0002 | 0x0001
            user32.SetWindowPos(hwnd, None, 0, 0, 0, 0, frame_changed)

        def publish_window_state() -> None:
            if window.events.loaded.is_set() and window.get_current_url() == url:
                maximized = "true" if user32.IsZoomed(window.native.Handle.ToInt64()) else "false"
                window.run_js(f"window.dispatchEvent(new CustomEvent('cipherwindowstate', {{detail: {maximized}}}))")

        def desktop_window(command: str) -> bool | None:
            if not isinstance(command, str) or window.get_current_url() != url:
                return None
            hwnd = window.native.Handle.ToInt64()
            if command == "state":
                return bool(user32.IsZoomed(hwnd))
            if command == "new":
                create_cipher_window()
            elif command == "minimize":
                window.minimize()
            elif command == "maximize":
                if user32.IsZoomed(hwnd):
                    window.restore()
                else:
                    window.maximize()
                return bool(user32.IsZoomed(hwnd))
            elif command == "move":
                from System import Action

                def begin_move() -> None:
                    if native.core is not None:
                        native.core.begin_move.argtypes = [wintypes.HWND]
                        native.core.begin_move.restype = None
                        native.core.begin_move(hwnd)
                        return
                    point = wintypes.POINT()
                    primary_button = 0x02 if user32.GetSystemMetrics(23) else 0x01  # SM_SWAPBUTTON
                    if user32.GetAsyncKeyState(primary_button) & 0x8000 and user32.GetCursorPos(ctypes.byref(point)):
                        # Release WebView's mouse capture on the window thread before starting the native move.
                        user32.ReleaseCapture()
                        screen_position = (point.x & 0xFFFF) | ((point.y & 0xFFFF) << 16)
                        user32.PostMessageW(hwnd, 0x00A1, 2, screen_position)  # WM_NCLBUTTONDOWN, HTCAPTION

                window.native.BeginInvoke(Action(begin_move))
            elif command == "close":
                window.destroy()
            else:
                return None
            return True

        window = webview.create_window(
            "Cipher", url, width=1350, height=900, min_size=(850, 600),
            frameless=True, easy_drag=False, shadow=True, background_color="#0F0E0E",
        )
        window.events.before_show += keep_resize_border
        window.events.maximized += publish_window_state
        window.events.restored += publish_window_state
        window.expose(choose_workspace_folder, open_chat_window, desktop_window, open_account_browser,
                      claim_existing_workspace)

    with socket.socket() as listener:
        try:
            listener.bind(("127.0.0.1", preferred_port))
        except OSError as exc:
            if not preferred_port:
                raise
            raise RuntimeError(f"Cipher sign-in needs port {preferred_port}. Close the app using it or choose another configured port.") from exc
        port = listener.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(
            app, host="127.0.0.1", port=port, log_config=None,
            access_log=False, timeout_graceful_shutdown=2,
        ))
        worker = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        worker.start()
        try:
            deadline = monotonic() + 15
            while not server.started:
                if not worker.is_alive() or monotonic() >= deadline:
                    raise RuntimeError("Cipher could not start its local analytics server.")
                sleep(0.05)

            webview.settings["ALLOW_DOWNLOADS"] = True
            create_cipher_window()
            webview.start(gui="edgechromium", private_mode=False, storage_path=str(app_data / "WebView"))
        finally:
            server.should_exit = True
            worker.join(timeout=3)
            stop_all()


def launch() -> None:
    if sys.platform != "win32":
        main()
        return
    log_dir = Path(os.environ.get("CIPHER_WORKSPACE_DIR", Path(os.environ["LOCALAPPDATA"]) / "Cipher"))
    log_dir.mkdir(parents=True, exist_ok=True)
    log_path = log_dir / "desktop.log"
    with log_path.open("a", encoding="utf-8", buffering=1) as log_file:
        if sys.stdout is None:
            sys.stdout = log_file
        if sys.stderr is None:
            sys.stderr = log_file
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
        kernel.CreateMutexW.restype = wintypes.HANDLE
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel.CloseHandle.restype = wintypes.BOOL
        mutex = kernel.CreateMutexW(None, False, "Local\\CipherDesktop")
        mutex_error = ctypes.get_last_error()
        try:
            if not mutex:
                raise ctypes.WinError(mutex_error)
            if mutex_error == 183:
                ctypes.windll.user32.MessageBoxW(None, "Cipher is already open.", "Cipher", 0x40)
                return
            main()
        except Exception as exc:
            traceback.print_exc(file=log_file)
            ctypes.windll.user32.MessageBoxW(None, f"{exc}\n\nLog: {log_path}", "Cipher could not start", 0x10)
            raise
        finally:
            if mutex:
                kernel.CloseHandle(mutex)


if __name__ == "__main__":
    launch()
