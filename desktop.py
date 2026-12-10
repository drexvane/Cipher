"""Run Cipher in a Windows WebView2 window with an embedded local server."""

from __future__ import annotations

import ctypes
import json
import os
import re
import socket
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
    if config_path.is_file():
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
    os.environ.setdefault("CIPHER_WORKSPACE_DIR", str(app_data / "workspaces"))
    os.environ.pop("CIPHER_WORKSPACE_USERS", None)
    os.environ.setdefault("DTP_AGENT_PROVIDER", "keyword")
    os.environ.setdefault("CIPHER_ENABLE_STUDIO", "1")
    import uvicorn
    import webview

    from dtp.api.account_auth import configured_auth
    from dtp.api.server import app
    from dtp.api.studio_runtime import stop_all
    from dtp.api.workspace_folders import grant_folder

    app.state.desktop_username = os.environ.get("USERNAME", "")
    auth = configured_auth()
    preferred_port = urlsplit(auth.origin).port if auth else 0

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.GetWindowLongW.restype = wintypes.LONG
    user32.SetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.LONG]
    user32.SetWindowLongW.restype = wintypes.LONG
    user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int,
                                    ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
    user32.IsZoomed.argtypes = [wintypes.HWND]
    user32.IsZoomed.restype = wintypes.BOOL
    user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
    user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]

    def create_cipher_window(chat_id: str | None = None) -> None:
        url = f"http://127.0.0.1:{port}/" + (f"?chat={chat_id}" if chat_id else "")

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

        def keep_resize_border() -> None:
            hwnd = window.native.Handle.ToInt64()
            # Keep the system resize frame and window commands without the Windows caption.
            style_index = -16  # GWL_STYLE
            resize_and_system_menu = 0x00040000 | 0x00080000 | 0x00020000 | 0x00010000
            user32.SetWindowLongW(hwnd, style_index, user32.GetWindowLongW(hwnd, style_index) | resize_and_system_menu)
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
                point = wintypes.POINT()
                if user32.GetCursorPos(ctypes.byref(point)):
                    screen_position = (point.x & 0xFFFF) | ((point.y & 0xFFFF) << 16)
                    user32.PostMessageW(hwnd, 0x00A1, 2, screen_position)  # WM_NCLBUTTONDOWN, HTCAPTION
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
        window.expose(choose_workspace_folder, open_chat_window, desktop_window, open_account_browser)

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
