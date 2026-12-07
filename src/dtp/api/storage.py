"""Small, atomic files for one Cipher workspace."""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
from uuid import uuid4

log = logging.getLogger(__name__)


def write_file(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{uuid4().hex}.tmp")
    try:
        with temporary.open("xb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def write_json(path: Path, value: dict) -> None:
    write_file(path, json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8"))


def read_json(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        log.exception("Unable to read workspace file %s", path.name)
        return {}
    return value if isinstance(value, dict) else {}
