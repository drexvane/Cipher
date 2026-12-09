"""Run Cipher in a Windows WebView2 window with an embedded local server."""

from __future__ import annotations

import ctypes
import os
import re
import socket
import sys
import traceback
from pathlib import Path
from threading import Thread
from time import monotonic, sleep
from ctypes import wintypes

def main() -> None:
    if sys.platform != "win32":
        raise SystemExit("Cipher Desktop requires Windows.")

    app_data = Path(os.environ["LOCALAPPDATA"]) / "Cipher"
    os.environ.setdefault("CIPHER_WORKSPACE_DIR", str(app_data / "workspaces"))
    os.environ.pop("CIPHER_WORKSPACE_USERS", None)
    os.environ.setdefault("DTP_AGENT_PROVIDER", "keyword")
    os.environ.setdefault("CIPHER_ENABLE_STUDIO", "1")
    import uvicorn
    import webview

    from dtp.api.server import app
    from dtp.api.studio_runtime import stop_all
    from dtp.api.workspace_folders import grant_folder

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

        window = webview.create_window("Cipher", url, width=1350, height=900, min_size=(850, 600))
        window.expose(choose_workspace_folder, open_chat_window)

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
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
