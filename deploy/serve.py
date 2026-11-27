#!/usr/bin/env python3
"""Serve the built field-hockey site.

The game runs in the browser. This process only hands out the files
Vite built. It listens on 127.0.0.1 so the Cloudflare tunnel is the
only way in, the same way Misio does.
"""

from __future__ import annotations

import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SITE = Path(__file__).resolve().parent / "site"


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(SITE), **kwargs)

    def end_headers(self):
        path = self.path.split("?", 1)[0]
        if path == "/" or path.endswith(".html"):
            self.send_header("Cache-Control", "no-cache")
        elif "/assets/" in path:
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description="Serve the field hockey game.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    if not (SITE / "index.html").is_file():
        raise SystemExit(f"Missing {SITE / 'index.html'}. Deploy the built site first.")
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Field hockey on http://{args.host}:{args.port}/", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
