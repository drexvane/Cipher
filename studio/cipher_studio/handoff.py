"""Read the table explicitly shared from the local Cipher desktop workspace."""

from hashlib import file_digest
from pathlib import Path
from shutil import copyfileobj
from uuid import uuid4

import pandas as pd


ACTIVE_TABLE = Path("inputs") / "active-table.parquet"
ACTIVE_DATABASE = Path("inputs") / "active-table.sqlite"


def read_active_table() -> pd.DataFrame:
    return pd.read_parquet(ACTIVE_TABLE)


def snapshot_active_table() -> tuple[pd.DataFrame, dict[str, str]]:
    """Keep a stable input path for a Studio project that is rerun later."""
    retained, digest = retain_input(ACTIVE_TABLE)
    return pd.read_parquet(retained), {
        "source_type": "file", "source": str(retained.resolve()),
        "source_label": "Cipher active table", "original_name": retained.name,
        "sha256": digest,
    }


def retain_input(path: Path) -> tuple[Path, str]:
    with path.open("rb", buffering=0) as source:
        digest = file_digest(source, "sha256").hexdigest()
        retained = path.with_name(f"cipher-{digest[:20]}{path.suffix}")
        if not retained.exists():
            intermediate = path.with_name(f"{uuid4().hex}.tmp")
            try:
                source.seek(0)
                with intermediate.open("xb") as copy:
                    copyfileobj(source, copy)
                intermediate.replace(retained)
            finally:
                intermediate.unlink(missing_ok=True)
    return retained, digest
