"""Temporary grants for folders chosen in Cipher's native Windows dialog."""

from pathlib import Path
from secrets import token_urlsafe
import os
import stat
from threading import Lock
from time import monotonic

_tickets: dict[str, tuple[Path, float]] = {}
_lock = Lock()


def grant_folder(folder: Path) -> str:
    root = folder.resolve(strict=True)
    if not root.is_dir():
        raise ValueError("Choose a folder.")
    now = monotonic()
    with _lock:
        for ticket, (_, deadline) in list(_tickets.items()):
            if deadline <= now:
                del _tickets[ticket]
        ticket = token_urlsafe(32)
        _tickets[ticket] = (root, now + 120)
    return ticket


def use_folder_grant(ticket: str) -> Path | None:
    with _lock:
        selection = _tickets.pop(ticket, None)
    if selection is None:
        return None
    root, deadline = selection
    return root if deadline > monotonic() else None


def linked(path: Path) -> bool:
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def resolve_folder_path(root: Path, path: str) -> Path:
    parts = path.split("/")
    if parts[0] != "folder" or any(
        not part or part in {".", ".."} or part.endswith((".", " "))
        or any(c in part for c in '\\:<>|"*?\x00')
        for part in parts[1:]
    ):
        raise ValueError("Invalid workspace folder path.")
    target = root
    if linked(root):
        raise ValueError("The working folder changed.")
    for part in parts[1:]:
        target = target / part
        if linked(target):
            raise ValueError("Linked files are outside the folder view.")
    target = target.resolve(strict=True)
    target.relative_to(root)
    return target


def folder_nodes(root: Path, directory: Path) -> list[dict]:
    nodes = []
    for child in directory.iterdir():
        try:
            if linked(child):
                continue
            if child.is_dir():
                kind = "directory"
            elif child.is_file():
                kind = "file"
            else:
                continue
            nodes.append({"name": child.name, "path": "folder/" + child.relative_to(root).as_posix(),
                          "type": kind, "extension": child.suffix.lower()})
        except OSError:
            continue
    return sorted(nodes, key=lambda node: (node["type"] != "directory", node["name"].casefold()))


def datasets_in_folder(root: Path, extensions: set[str]) -> list[str]:
    from .. import native
    if native.core is not None:
        return native.scan(root, extensions)
    datasets = []
    for directory, names, files in os.walk(root, followlinks=False):
        parent = Path(directory)
        names[:] = [name for name in names if not _linked_or_unavailable(parent / name)]
        for name in files:
            child = parent / name
            if child.suffix.lower() in extensions and not _linked_or_unavailable(child) and child.is_file():
                datasets.append(child.relative_to(root).as_posix())
    return sorted(datasets, key=str.casefold)


def _linked_or_unavailable(path: Path) -> bool:
    try:
        return linked(path)
    except OSError:
        return True
