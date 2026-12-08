"""Keep the local Streamlit process tied to the life of the Cipher desktop app."""

import os
from threading import Thread

import psutil
from streamlit.web.cli import main


def exit_with_desktop(parent_pid: int) -> None:
    try:
        psutil.Process(parent_pid).wait()
    except psutil.NoSuchProcess:
        pass
    os._exit(0)


if __name__ == "__main__":
    parent_pid = int(os.environ["CIPHER_STUDIO_PARENT_PID"])
    Thread(target=exit_with_desktop, args=(parent_pid,), daemon=True).start()
    main()
