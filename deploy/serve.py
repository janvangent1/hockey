#!/usr/bin/env python3
"""Serve the field-hockey game, the multiplayer lobby and the admin page.

- Static files: the site Vite built (the game itself runs in the browser).
- /ws: a WebSocket for the multiplayer lobby, rooms, chat, and relaying game and voice
  messages between the two players of a room. One browser (the host) runs the match.
- /api/event: the game reports what is played (mode, difficulty, ...) for the statistics.
- /admin: statistics page, behind a password.

Python standard library only, so the Raspberry Pi needs nothing extra. Listens on
127.0.0.1; the Cloudflare tunnel is the only way in (it carries WebSockets too).
Visitors are counted anonymously: a daily salted hash, no IP addresses are stored.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import json
import os
import secrets
import struct
import threading
import time
from datetime import date, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs

HERE = Path(__file__).resolve().parent
SITE = HERE / "site"
DATA = HERE / "data"
# Password for /admin, from the HOCKEY_ADMIN_PASSWORD environment variable. There is no default:
# without it, /admin is switched off.
ADMIN_PASSWORD = os.environ.get("HOCKEY_ADMIN_PASSWORD", "")
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_CLIENTS = 200
MAX_FRAME = 256 * 1024


# --------------------------------------------------------------------------- statistics

# How many days of device/browser counts to keep in stats.json.
AGENT_DAYS = 90
BOT_MARKERS = (
    "bot", "crawl", "spider", "slurp", "curl", "wget", "python", "httpclient", "go-http", "java/",
    "headless", "lighthouse", "facebookexternalhit", "whatsapp", "telegram", "preview", "monitor",
)


def classify_agent(agent: str) -> dict[str, str]:
    """Rough device, browser and OS of a User-Agent string. Nothing else is kept from it."""
    ua = agent.lower()
    if not ua or any(m in ua for m in BOT_MARKERS):
        return {"device": "bot", "browser": "bot", "os": "bot"}

    if "iphone" in ua or "ipod" in ua:
        os_name = "iOS"
    elif "ipad" in ua:
        os_name = "iPadOS"
    elif "android" in ua:
        os_name = "Android"
    elif "cros" in ua:
        os_name = "ChromeOS"
    elif "windows" in ua:
        os_name = "Windows"
    elif "macintosh" in ua or "mac os x" in ua:
        os_name = "macOS"  # iPads ask for the desktop site by default and land here too
    elif "linux" in ua:
        os_name = "Linux"
    else:
        os_name = "other"

    if any(m in ua for m in ("smart-tv", "smarttv", "tizen", "webos", "crkey", "appletv")):
        device = "tv"
    elif os_name == "iPadOS" or "tablet" in ua or "kindle" in ua or "silk/" in ua or (os_name == "Android" and "mobile" not in ua):
        device = "tablet"
    elif os_name in ("iOS", "Android") or "mobile" in ua:
        device = "phone"
    else:
        device = "desktop"

    if "fban" in ua or "fbav" in ua:
        browser = "Facebook-app"
    elif "instagram" in ua:
        browser = "Instagram-app"
    elif "edg/" in ua or "edga/" in ua or "edgios/" in ua:
        browser = "Edge"
    elif "samsungbrowser" in ua:
        browser = "Samsung Internet"
    elif "opr/" in ua or "opera" in ua:
        browser = "Opera"
    elif "firefox" in ua or "fxios" in ua:
        browser = "Firefox"
    elif "crios" in ua or "chrome" in ua or "chromium" in ua:
        browser = "Chrome"
    elif "safari" in ua:
        browser = "Safari"
    else:
        browser = "other"
    return {"device": device, "browser": browser, "os": os_name}


class Stats:
    """Counters kept in data/stats.json, written a few seconds after a change."""

    KEYS = ("mode", "difficulty", "opponent", "multiplayer")
    ALLOWED = {
        "type": {"match_start", "training_start", "mp_start", "match_end", "goal"},
        "mode": {"outdoor", "indoor"},
        "difficulty": {"easy", "normal", "hard"},
        "opponent": {"leeuwen", "draken", "panters", "zeemeeuwen"},
        "multiplayer": {"versus", "coop"},
    }

    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.Lock()
        self.salt = secrets.token_hex(16)
        self.seen: dict[str, set[str]] = {}
        self.timer: threading.Timer | None = None
        self.data = {"visits": {}, "visitors": {}, "bots": {}, "agents": {}, "events": {}, "mode": {}, "difficulty": {}, "opponent": {}, "multiplayer": {}, "since": date.today().isoformat()}
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                self.data.update(loaded)
        except (OSError, ValueError):
            pass

    def _bump(self, group: str, key: str, n: int = 1) -> None:
        bucket = self.data.setdefault(group, {})
        bucket[key] = int(bucket.get(key, 0)) + n

    def visit(self, ip: str, agent: str) -> None:
        today = date.today().isoformat()
        token = hashlib.sha256(f"{self.salt}|{today}|{ip}|{agent}".encode()).hexdigest()[:20]
        kind = classify_agent(agent)
        with self.lock:
            self._bump("visits", today)
            seen = self.seen.setdefault(today, set())
            if token not in seen:
                seen.add(token)
                if kind["device"] == "bot":
                    self._bump("bots", today)
                else:
                    self._bump("visitors", today)
                # Per day and per unique visitor: device, browser and operating system.
                agents = self.data.setdefault("agents", {})
                day = agents.setdefault(today, {})
                for group, value in kind.items():
                    bucket = day.setdefault(group, {})
                    bucket[value] = int(bucket.get(value, 0)) + 1
                cutoff = (date.today() - timedelta(days=AGENT_DAYS)).isoformat()
                for old in [d for d in agents if d < cutoff]:
                    del agents[old]
            for day in list(self.seen):
                if day != today:
                    del self.seen[day]
        self._save_soon()

    def event(self, payload: dict) -> None:
        kind = payload.get("type")
        if kind not in self.ALLOWED["type"]:
            return
        with self.lock:
            self._bump("events", kind)
            if kind in ("match_start", "mp_start", "training_start"):
                for key in self.KEYS:
                    value = payload.get(key)
                    if value in self.ALLOWED[key]:
                        self._bump(key, value)
        self._save_soon()

    def snapshot(self) -> dict:
        with self.lock:
            return json.loads(json.dumps(self.data))

    def _save_soon(self) -> None:
        with self.lock:
            if self.timer is None:
                self.timer = threading.Timer(4.0, self._save)
                self.timer.daemon = True
                self.timer.start()

    def _save(self) -> None:
        with self.lock:
            self.timer = None
            text = json.dumps(self.data, indent=1)
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, self.path)
        except OSError as exc:
            print(f"stats: could not save: {exc}", flush=True)


# --------------------------------------------------------------------------- multiplayer hub


class Client:
    def __init__(self, handler: "Handler"):
        self.id = secrets.token_hex(4)
        self.handler = handler
        self.name = "Speler"
        self.room: str | None = None
        self.send_lock = threading.Lock()
        self.alive = True
        self.last_chat = 0.0

    def send(self, obj: dict) -> None:
        if not self.alive:
            return
        data = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        try:
            with self.send_lock:
                self.handler.ws_send(data)
        except OSError:
            self.alive = False


class Hub:
    """Lobby, rooms of two players, chat, and message relay between room members."""

    def __init__(self):
        self.lock = threading.Lock()
        self.clients: dict[str, Client] = {}
        self.rooms: dict[str, dict] = {}

    # -- helpers (call with lock held)
    def _room_view(self, room: dict) -> dict:
        host = self.clients.get(room["host"])
        guest = self.clients.get(room["guest"]) if room["guest"] else None
        return {
            "id": room["id"],
            "mode": room["mode"],
            "game": room["game"],
            "difficulty": room["difficulty"],
            "opponent": room["opponent"],
            "started": room["started"],
            "host": {"id": host.id, "name": host.name} if host else None,
            "guest": {"id": guest.id, "name": guest.name} if guest else None,
        }

    def _in_lobby(self, c: Client) -> bool:
        room = self.rooms.get(c.room or "")
        return room is None or not room["guest"]

    def _lobby(self) -> dict:
        rooms = [self._room_view(r) for r in self.rooms.values()]
        return {"t": "lobby", "rooms": rooms, "online": len(self.clients)}

    def _broadcast_lobby(self) -> None:
        msg = self._lobby()
        for c in list(self.clients.values()):
            if not c.room:
                c.send(msg)

    def _send_room(self, room: dict) -> None:
        view = self._room_view(room)
        for role in ("host", "guest"):
            cid = room[role]
            c = self.clients.get(cid) if cid else None
            if c:
                c.send({"t": "room", "room": view, "you": role})

    def _leave(self, c: Client) -> None:
        rid = c.room
        c.room = None
        room = self.rooms.get(rid) if rid else None
        if not room:
            return
        if room["host"] == c.id:
            # Host left: the room closes and the guest goes back to the lobby.
            other = self.clients.get(room["guest"]) if room["guest"] else None
            del self.rooms[rid]
            if other:
                other.room = None
                other.send({"t": "closed", "reason": f"{c.name} heeft de kamer verlaten."})
        else:
            room["guest"] = None
            room["started"] = False
            host = self.clients.get(room["host"])
            if host:
                host.send({"t": "peer_left", "name": c.name})
            self._send_room(room)

    # -- public
    def add(self, c: Client) -> bool:
        with self.lock:
            if len(self.clients) >= MAX_CLIENTS:
                return False
            self.clients[c.id] = c
        c.send({"t": "welcome", "id": c.id})
        return True

    def remove(self, c: Client) -> None:
        with self.lock:
            c.alive = False
            self._leave(c)
            self.clients.pop(c.id, None)
            self._broadcast_lobby()

    def online(self) -> tuple[int, int]:
        with self.lock:
            return len(self.clients), len(self.rooms)

    def handle(self, c: Client, msg: dict) -> None:
        t = msg.get("t")
        with self.lock:
            if t == "hello":
                name = str(msg.get("name") or "Speler").strip()[:16] or "Speler"
                c.name = name
                c.send(self._lobby())
            elif t == "chat":
                text = str(msg.get("text") or "").strip()[:200]
                now = time.time()
                if not text or now - c.last_chat < 0.4:
                    return
                c.last_chat = now
                out = {"t": "chat", "from": c.name, "text": text}
                room = self.rooms.get(c.room or "")
                if room and room["guest"]:
                    for cid in (room["host"], room["guest"]):
                        other = self.clients.get(cid) if cid else None
                        if other:
                            other.send({**out, "scope": "room"})
                else:
                    # Lobby chat: everyone not yet paired up, including hosts waiting in an empty room.
                    for other in self.clients.values():
                        if self._in_lobby(other):
                            other.send({**out, "scope": "lobby"})
            elif t == "create":
                self._leave(c)
                rid = secrets.token_hex(3)
                mode = msg.get("mode") if msg.get("mode") in ("versus", "coop") else "versus"
                game = msg.get("game") if msg.get("game") in ("outdoor", "indoor") else "outdoor"
                difficulty = msg.get("difficulty") if msg.get("difficulty") in ("easy", "normal", "hard") else "normal"
                opponent = msg.get("opponent") if msg.get("opponent") in ("leeuwen", "draken", "panters", "zeemeeuwen") else "leeuwen"
                self.rooms[rid] = {"id": rid, "host": c.id, "guest": None, "mode": mode, "game": game, "difficulty": difficulty, "opponent": opponent, "started": False}
                c.room = rid
                self._send_room(self.rooms[rid])
                self._broadcast_lobby()
            elif t == "join":
                room = self.rooms.get(str(msg.get("room")))
                if not room or room["guest"] or room["host"] == c.id:
                    c.send({"t": "error", "text": "Deze kamer is vol of bestaat niet meer."})
                    return
                self._leave(c)
                room["guest"] = c.id
                c.room = room["id"]
                self._send_room(room)
                self._broadcast_lobby()
            elif t == "leave":
                self._leave(c)
                c.send(self._lobby())
                self._broadcast_lobby()
            elif t == "start":
                room = self.rooms.get(c.room or "")
                if not room or room["host"] != c.id or not room["guest"]:
                    return
                room["started"] = True
                view = self._room_view(room)
                for role in ("host", "guest"):
                    other = self.clients.get(room[role])
                    if other:
                        other.send({"t": "started", "room": view, "you": role})
                self._broadcast_lobby()
            elif t == "relay":
                room = self.rooms.get(c.room or "")
                if not room:
                    return
                target = room["guest"] if room["host"] == c.id else room["host"]
                other = self.clients.get(target) if target else None
                if other:
                    other.send({"t": "relay", "data": msg.get("data")})
            elif t == "ping":
                c.send({"t": "pong"})


HUB = Hub()
STATS: Stats | None = None
SESSIONS: dict[str, float] = {}
FAILED: dict[str, list[float]] = {}


# --------------------------------------------------------------------------- HTTP + WebSocket


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(SITE), **kwargs)

    def log_message(self, fmt, *args):  # quieter log: no line per file request
        if "/ws" in self.path or "/api" in self.path or "/admin" in self.path:
            super().log_message(fmt, *args)

    def client_ip(self) -> str:
        return self.headers.get("CF-Connecting-IP") or self.headers.get("X-Forwarded-For", "").split(",")[0].strip() or self.client_address[0]

    def end_headers(self):
        path = self.path.split("?", 1)[0]
        if path == "/" or path.endswith(".html"):
            self.send_header("Cache-Control", "no-cache")
        elif "/assets/" in path:
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        super().end_headers()

    # -- routes
    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/ws" and self.headers.get("Upgrade", "").lower() == "websocket":
            return self.websocket()
        if path in ("/admin", "/admin/"):
            return self.admin_page()
        if path in ("/", "/index.html") and STATS:
            STATS.visit(self.client_ip(), self.headers.get("User-Agent", ""))
        return super().do_GET()

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        length = min(int(self.headers.get("Content-Length") or 0), 16 * 1024)
        body = self.rfile.read(length) if length else b""
        if path == "/api/event":
            try:
                payload = json.loads(body.decode("utf-8") or "{}")
                if isinstance(payload, dict) and STATS:
                    STATS.event(payload)
            except ValueError:
                pass
            return self.reply(204, b"", "text/plain")
        if path in ("/admin", "/admin/"):
            return self.admin_login(body)
        return self.reply(404, b"Not found", "text/plain")

    def reply(self, code: int, body: bytes, ctype: str, headers: dict | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if body:
            self.wfile.write(body)

    # -- admin
    def session_ok(self) -> bool:
        cookie = self.headers.get("Cookie", "")
        for part in cookie.split(";"):
            k, _, v = part.strip().partition("=")
            if k == "hockey_admin" and SESSIONS.get(v, 0) > time.time():
                return True
        return False

    def admin_off(self) -> None:
        self.reply(503, admin_html("Beheer staat uit: er is geen wachtwoord ingesteld (HOCKEY_ADMIN_PASSWORD).", form=False).encode(), "text/html; charset=utf-8")

    def admin_login(self, body: bytes) -> None:
        if not ADMIN_PASSWORD:
            return self.admin_off()
        ip = hashlib.sha256(self.client_ip().encode()).hexdigest()[:16]
        now = time.time()
        attempts = [t for t in FAILED.get(ip, []) if now - t < 600]
        if len(attempts) >= 5:
            return self.reply(429, admin_html("Te veel pogingen. Probeer het over 10 minuten opnieuw.").encode(), "text/html; charset=utf-8")
        password = parse_qs(body.decode("utf-8", "replace")).get("password", [""])[0]
        if not secrets.compare_digest(password, ADMIN_PASSWORD):
            attempts.append(now)
            FAILED[ip] = attempts
            return self.reply(401, admin_html("Verkeerd wachtwoord.").encode(), "text/html; charset=utf-8")
        FAILED.pop(ip, None)
        token = secrets.token_urlsafe(24)
        SESSIONS[token] = now + 12 * 3600
        secure = "; Secure" if self.headers.get("CF-Connecting-IP") or self.headers.get("X-Forwarded-Proto") == "https" else ""
        self.reply(303, b"", "text/plain", {"Location": "/admin", "Set-Cookie": f"hockey_admin={token}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=43200{secure}"})

    def admin_page(self) -> None:
        if not ADMIN_PASSWORD:
            return self.admin_off()
        if not self.session_ok():
            return self.reply(200, admin_html().encode(), "text/html; charset=utf-8")
        online, rooms = HUB.online()
        stats = STATS.snapshot() if STATS else {}
        self.reply(200, stats_html(stats, online, rooms).encode(), "text/html; charset=utf-8")

    # -- WebSocket (RFC 6455, text frames)
    def websocket(self) -> None:
        key = self.headers.get("Sec-WebSocket-Key", "")
        accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()
        self.send_response(101, "Switching Protocols")
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", accept)
        super().end_headers()
        self.wfile.flush()
        self.close_connection = True
        self.ws_lock = threading.Lock()
        self.connection.settimeout(90)
        client = Client(self)
        if not HUB.add(client):
            return
        try:
            while client.alive:
                frame = self.ws_recv()
                if frame is None:
                    break
                try:
                    msg = json.loads(frame)
                except ValueError:
                    continue
                if isinstance(msg, dict):
                    HUB.handle(client, msg)
        except (OSError, ConnectionError, struct.error):
            pass
        finally:
            HUB.remove(client)

    def _read(self, n: int) -> bytes:
        data = b""
        while len(data) < n:
            chunk = self.rfile.read(n - len(data))
            if not chunk:
                raise ConnectionError("closed")
            data += chunk
        return data

    def ws_recv(self) -> str | None:
        while True:
            b1, b2 = self._read(2)
            opcode = b1 & 0x0F
            masked = b2 & 0x80
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack(">H", self._read(2))[0]
            elif length == 127:
                length = struct.unpack(">Q", self._read(8))[0]
            if length > MAX_FRAME:
                return None
            mask = self._read(4) if masked else b"\0\0\0\0"
            payload = bytearray(self._read(length))
            for i in range(length):
                payload[i] ^= mask[i % 4]
            if opcode == 0x8:  # close
                return None
            if opcode == 0x9:  # ping -> pong
                self.ws_send(bytes(payload), opcode=0xA)
                continue
            if opcode in (0x1, 0x0):
                return payload.decode("utf-8", "replace")
            # binary / pong: ignore

    def ws_send(self, data: bytes, opcode: int = 0x1) -> None:
        header = bytes([0x80 | opcode])
        n = len(data)
        if n < 126:
            header += bytes([n])
        elif n < 65536:
            header += bytes([126]) + struct.pack(">H", n)
        else:
            header += bytes([127]) + struct.pack(">Q", n)
        with self.ws_lock:  # replies (pong) and relayed messages come from different threads
            self.wfile.write(header + data)
            self.wfile.flush()


# --------------------------------------------------------------------------- admin pages

STYLE = """
body{font-family:Segoe UI,system-ui,sans-serif;background:#0b1a33;color:#e8eef7;margin:0;padding:24px}
h1{margin:0 0 4px;font-size:26px} h2{font-size:16px;margin:22px 0 8px;color:#ffe08a;letter-spacing:.06em;text-transform:uppercase}
.card{background:#13284d;border-radius:10px;padding:16px 18px;max-width:920px;margin:0 auto 14px}
.kpis{display:flex;gap:12px;flex-wrap:wrap}.kpi{background:#0b1a33;border-radius:8px;padding:10px 14px;min-width:120px}
.kpi b{display:block;font-size:24px}.kpi span{font-size:12px;opacity:.7}
table{border-collapse:collapse;width:100%}td,th{padding:5px 8px;text-align:left;border-bottom:1px solid #22406f;font-size:14px}
.bar{height:10px;background:#6cc0f0;border-radius:5px}
input{font-size:16px;padding:8px 10px;border-radius:6px;border:none} button{font-size:16px;padding:8px 16px;border-radius:6px;border:none;background:#ffe08a;font-weight:700}
.msg{color:#ff8a8a} .muted{opacity:.6;font-size:12px}
"""

LABELS = {
    "match_start": "Wedstrijden gestart", "training_start": "Trainingen gestart", "mp_start": "Multiplayer gestart",
    "match_end": "Wedstrijden uitgespeeld", "goal": "Doelpunten",
    "outdoor": "Veldhockey", "indoor": "Zaalhockey", "easy": "Makkelijk", "normal": "Normaal", "hard": "Moeilijk",
    "leeuwen": "Rode Leeuwen", "draken": "Groene Draken", "panters": "Zwarte Panters", "zeemeeuwen": "Oranje Zeemeeuwen",
    "versus": "Tegen elkaar", "coop": "Samen",
    "phone": "Telefoon", "tablet": "Tablet", "desktop": "Computer", "tv": "Tv", "bot": "Bots", "other": "Anders",
}


def admin_html(message: str = "", form: bool = True) -> str:
    msg = f'<p class="msg">{html.escape(message)}</p>' if message else ""
    login = '<form method="post" action="/admin"><input type="password" name="password" placeholder="Wachtwoord" autofocus> <button>Inloggen</button></form>' if form else ""
    return f"""<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Gantoise Hockey — admin</title><style>{STYLE}</style></head><body><div class="card" style="max-width:360px">
<h1>Admin</h1><p class="muted">Statistieken van Gantoise Hockey</p>{msg}
{login}
</div></body></html>"""


def table(title: str, counts: dict) -> str:
    if not counts:
        return f"<h2>{html.escape(title)}</h2><p class='muted'>Nog geen gegevens.</p>"
    top = max(counts.values()) or 1
    rows = "".join(
        f"<tr><td>{html.escape(LABELS.get(k, k))}</td><td style='width:55%'><div class='bar' style='width:{100 * v / top:.0f}%'></div></td><td>{v}</td></tr>"
        for k, v in sorted(counts.items(), key=lambda kv: -kv[1])
    )
    return f"<h2>{html.escape(title)}</h2><table>{rows}</table>"


def agent_totals(agents: dict, days: list[str], group: str) -> dict:
    """Sum one group (device, browser, os) over the given days, without bots."""
    out: dict[str, int] = {}
    for d in days:
        for k, v in agents.get(d, {}).get(group, {}).items():
            if k != "bot":
                out[k] = out.get(k, 0) + int(v)
    return out


def device_split(counts: dict) -> str:
    parts = [f"{counts[k]} {LABELS[k].lower()}" for k in ("phone", "tablet", "desktop", "tv") if counts.get(k)]
    return ", ".join(parts) or "—"


def stats_html(s: dict, online: int, rooms: int) -> str:
    visits = s.get("visits", {})
    visitors = s.get("visitors", {})
    bots = s.get("bots", {})
    agents = s.get("agents", {})
    today = date.today()
    days = [(today - timedelta(days=i)).isoformat() for i in range(13, -1, -1)]
    month = [(today - timedelta(days=i)).isoformat() for i in range(30)]
    top = max([visits.get(d, 0) for d in days] + [1])
    day_rows = "".join(
        f"<tr><td>{d[8:]}/{d[5:7]}</td><td style='width:35%'><div class='bar' style='width:{100 * visits.get(d, 0) / top:.0f}%'></div></td>"
        f"<td>{visits.get(d, 0)} bezoeken</td><td>{visitors.get(d, 0)} bezoekers</td>"
        f"<td class='muted'>{html.escape(device_split(agents.get(d, {}).get('device', {})))}</td><td class='muted'>{bots.get(d, 0) or ''}{' bots' if bots.get(d) else ''}</td></tr>"
        for d in days
    )
    ev = s.get("events", {})
    kpis = [
        ("Nu online", online), ("Open kamers", rooms),
        ("Bezoeken totaal", sum(visits.values())), ("Bezoekers vandaag", visitors.get(today.isoformat(), 0)),
        ("Wedstrijden", ev.get("match_start", 0)), ("Multiplayer", ev.get("mp_start", 0)),
        ("Trainingen", ev.get("training_start", 0)), ("Doelpunten", ev.get("goal", 0)),
    ]
    kpi_html = "".join(f"<div class='kpi'><b>{v}</b><span>{html.escape(k)}</span></div>" for k, v in kpis)
    return f"""<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="30"><title>Gantoise Hockey — statistieken</title><style>{STYLE}</style></head><body>
<div class="card"><h1>Gantoise Hockey — statistieken</h1><p class="muted">Sinds {html.escape(str(s.get('since', '')))} · ververst elke 30 s · bezoekers anoniem geteld (geen IP-adressen bewaard)</p>
<div class="kpis">{kpi_html}</div></div>
<div class="card"><h2>Bezoeken per dag (14 dagen)</h2><table>{day_rows}</table>
<p class="muted">Bezoekers = unieke bezoekers per dag. Bots en linkvoorbeelden (WhatsApp, ...) tellen niet mee als bezoeker.</p></div>
<div class="card"><p class="muted">Unieke bezoekers, laatste 30 dagen. iPads tonen zich meestal als Mac (computer).</p>
{table('Toestel', agent_totals(agents, month, 'device'))}{table('Browser', agent_totals(agents, month, 'browser'))}{table('Besturingssysteem', agent_totals(agents, month, 'os'))}</div>
<div class="card">{table('Spelvorm', s.get('mode', {}))}{table('Moeilijkheid', s.get('difficulty', {}))}</div>
<div class="card">{table('Tegenstander', s.get('opponent', {}))}{table('Multiplayer', s.get('multiplayer', {}))}{table('Gebeurtenissen', ev)}</div>
</body></html>"""


# --------------------------------------------------------------------------- main


def main():
    global SITE, STATS
    parser = argparse.ArgumentParser(description="Serve the field hockey game.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--site", default=str(SITE), help="folder with the built site (default: ./site)")
    parser.add_argument("--data", default=str(DATA), help="folder for statistics (default: ./data)")
    args = parser.parse_args()
    SITE = Path(args.site).resolve()
    if not (SITE / "index.html").is_file():
        raise SystemExit(f"Missing {SITE / 'index.html'}. Deploy the built site first.")
    STATS = Stats(Path(args.data).resolve() / "stats.json")
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    print(f"Field hockey on http://{args.host}:{args.port}/ (WebSocket /ws, admin /admin)", flush=True)
    if not ADMIN_PASSWORD:
        print("HOCKEY_ADMIN_PASSWORD is not set: /admin is switched off.", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
