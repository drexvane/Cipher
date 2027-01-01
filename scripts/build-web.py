"""Copy the canonical Cipher UI into a standalone web distribution."""

from pathlib import Path
from shutil import copyfile, copytree

import plotly

ROOT = Path(__file__).resolve().parents[1]
DESTINATION = ROOT / "dist" / "web"
DESTINATION.mkdir(parents=True, exist_ok=True)
for name in (
    "index.html", "app.js", "style.css", "ocean-reflection.svg", "cipher-logo.svg", "config.js",
    "PublicSans-Variable-latin.woff2", "GeistMono-Variable.woff2", "cipher-delimited.js", "cipher-match.mjs",
):
    copyfile(ROOT / "cipher-ui" / name, DESTINATION / name)
copyfile(Path(plotly.__file__).parent / "package_data" / "plotly.min.js",
         DESTINATION / "plotly.min.js")
copytree(ROOT / "licenses", DESTINATION / "licenses", dirs_exist_ok=True)
