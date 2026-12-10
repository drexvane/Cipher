"""Render the browser handoff shown after Cipher account verification."""

import base64
import hashlib
from html import escape
from typing import Literal

from fastapi.responses import HTMLResponse


_STYLES = """
:root {
    color-scheme: dark light;
    --canvas: #0f0e0e;
    --lift: #1c1b1b;
    --ink: #ffffff;
    --muted: #bdbdbd;
    --accent: #fe2e4b;
    font: 16px/1.55 "Segoe UI", system-ui, sans-serif;
}
@media (prefers-color-scheme: light) {
    :root {
        --canvas: #ffffff;
        --lift: #f1f1f1;
        --ink: #0f0e0e;
        --muted: #4b4a4b;
        --accent: #b61936;
    }
}
* { box-sizing: border-box; }
body {
    display: grid;
    grid-template-rows: auto 1fr;
    min-block-size: 100vh;
    min-block-size: 100svh;
    margin: 0;
    color: var(--ink);
    background: var(--canvas) radial-gradient(ellipse at 50% 43%, var(--lift), var(--canvas) 65%);
}
header {
    padding: clamp(20px, 4vw, 44px);
    font-size: 1.125rem;
    font-weight: 700;
    letter-spacing: -.03em;
}
main {
    place-self: center;
    inline-size: min(100%, 36rem);
    padding: 1.5rem 1.25rem 5rem;
    text-align: center;
}
.status-mark {
    display: grid;
    place-items: center;
    inline-size: 64px;
    block-size: 64px;
    margin: 0 auto 1.5rem;
    border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--canvas));
    border-radius: 50%;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, var(--lift));
}
.status-mark svg { inline-size: 28px; block-size: 28px; }
h1 {
    margin: 0;
    font-size: 2.25rem;
    font-weight: 650;
    line-height: 1.12;
    letter-spacing: -.035em;
    text-wrap: balance;
}
p { margin: .75rem 0 0; color: var(--muted); text-wrap: pretty; }
@media (max-width: 400px) {
    h1 { font-size: 1.875rem; }
    main { padding-block-end: 3rem; }
}
"""
_STYLE_HASH = base64.b64encode(hashlib.sha256(_STYLES.encode()).digest()).decode()

_STATES = {
    200: ("Sign-in verified", "You can close this tab and return to Cipher.", "M5 12l4 4L19 6"),
    400: ("Sign-in couldn’t finish", "Return to Cipher and try signing in again.", "M12 4v10m0 5h.01"),
    409: ("This link can’t be used", "It may have expired or already been used. Return to Cipher to start again.",
          "M12 8v4l2.5 2.5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0"),
}


def callback_page(status: Literal[200, 400, 409] = 200) -> HTMLResponse:
    title, message, mark = _STATES[status]
    return HTMLResponse(
        f"""<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="dark light">
    <title>{escape(title)} · Cipher</title>
    <style>{_STYLES}</style>
</head>
<body>
    <header>Cipher</header>
    <main>
        <div class="status-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
                 stroke-linecap="round" stroke-linejoin="round"><path d="{mark}"/></svg>
        </div>
        <h1>{escape(title)}</h1>
        <p>{escape(message)}</p>
    </main>
</body>
</html>""",
        status_code=status,
        headers={
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": f"default-src 'none'; style-src 'sha256-{_STYLE_HASH}'",
        },
    )
