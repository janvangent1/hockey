#!/usr/bin/env python3
"""Serve the field-hockey game, the multiplayer lobby and the admin page.

- Static files: the site Vite built (the game itself runs in the browser).
- /ws: a WebSocket for the multiplayer lobby, rooms, chat, and relaying game and voice
  messages between the players of a room (two to four). One browser (the host) runs the match.
- /api/event: the game reports what is played (mode, difficulty, ...) for the statistics.
- /api/scores: the leaderboard of the trainings (a nickname and a score, nothing else).
- /admin: statistics page, behind a password.

Python standard library only, so the Raspberry Pi needs nothing extra. Listens on
127.0.0.1; the Cloudflare tunnel is the only way in (it carries WebSockets too).
Visitors are counted anonymously: a daily salted hash, no IP addresses are stored.
"""

from __future__ import annotations

import argparse
import base64
import re
import hashlib
import html
import json
import os
import secrets
import signal
import socket
import struct
import sys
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
def admin_password_from_env() -> str:
    """The /admin password. The deployer writes it base64-encoded (HOCKEY_ADMIN_PASSWORD_B64), so
    any character can be in it without clashing with the systemd environment file. A plain
    HOCKEY_ADMIN_PASSWORD works too (handy locally, and for a file written by hand on the Pi)."""
    encoded = os.environ.get("HOCKEY_ADMIN_PASSWORD_B64", "").strip()
    if encoded:
        try:
            return base64.b64decode(encoded, validate=True).decode("utf-8")
        except ValueError:  # also bad base64 and bad UTF-8
            print("HOCKEY_ADMIN_PASSWORD_B64 could not be decoded; trying HOCKEY_ADMIN_PASSWORD.", flush=True)
    return os.environ.get("HOCKEY_ADMIN_PASSWORD", "")


ADMIN_PASSWORD = admin_password_from_env()
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_CLIENTS = 200
MAX_FRAME = 256 * 1024
# Age categories the game knows (src/sim/category.ts).
CATEGORIES = ("u10", "u12", "senior")
WEATHERS = ("sun", "rain", "night", "nightrain")


# --------------------------------------------------------------------------- saved data


def load_json(path: Path, what: str) -> dict | None:
    """The dict saved in `path`, or None when there is none yet.

    A file that is there but can't be read as a dict (a damaged SD card, a half-written copy) is
    moved aside as e.g. stats.json.broken-20261202-153000 and kept: otherwise the next save would
    write the empty counters over it and the old numbers would be gone for good.
    """
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except OSError as exc:
        print(f"{what}: could not read {path}: {exc}", flush=True)
        return None
    try:
        loaded = json.loads(text)
        if isinstance(loaded, dict):
            return loaded
    except ValueError:
        pass
    aside = path.with_name(f"{path.name}.broken-{time.strftime('%Y%m%d-%H%M%S')}")
    try:
        os.replace(path, aside)
        print(f"{what}: {path.name} could not be read; kept as {aside.name}, starting a new one", flush=True)
    except OSError as exc:
        print(f"{what}: {path.name} could not be read or moved aside: {exc}", flush=True)
    return None


def save_json(path: Path, text: str, what: str) -> None:
    """Write through a temporary file, so a crash halfway never leaves a cut-off file behind."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        with open(tmp, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    except OSError as exc:
        print(f"{what}: could not save: {exc}", flush=True)


class SavesSoon:
    """Writes a few seconds after a change (many changes, one write), and at once on `flush`."""

    DELAY = 4.0

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.timer: threading.Timer | None = None

    def _text(self) -> str:  # called with the lock held
        raise NotImplementedError

    def _write(self, text: str) -> None:
        raise NotImplementedError

    def _save_soon(self) -> None:
        with self.lock:
            if self.timer is None:
                self.timer = threading.Timer(self.DELAY, self._save)
                self.timer.daemon = True
                self.timer.start()

    def _save(self) -> None:
        with self.lock:
            self.timer = None
            text = self._text()
        self._write(text)

    def flush(self) -> None:
        """Write a pending change now (the server is stopping, e.g. for a deploy)."""
        with self.lock:
            pending = self.timer is not None
            if self.timer is not None:
                self.timer.cancel()
        if pending:
            self._save()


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


class Stats(SavesSoon):
    """Counters kept in data/stats.json, written a few seconds after a change."""

    KEYS = ("mode", "category", "difficulty", "opponent", "multiplayer")
    ALLOWED = {
        "type": {"match_start", "training_start", "mp_start", "match_end", "goal", "tennis_start", "padel_start"},
        "mode": {"outdoor", "indoor"},
        "category": set(CATEGORIES),
        "difficulty": {"easy", "normal", "hard"},
        "opponent": {"leeuwen", "draken", "panters", "zeemeeuwen"},
        "multiplayer": {"versus", "coop", "duo"},
    }

    def __init__(self, path: Path):
        super().__init__()
        self.path = path
        self.salt = secrets.token_hex(16)
        self.seen: dict[str, set[str]] = {}
        self.data = {"visits": {}, "visitors": {}, "bots": {}, "agents": {}, "events": {}, "mode": {}, "category": {}, "difficulty": {}, "opponent": {}, "multiplayer": {}, "since": date.today().isoformat()}
        loaded = load_json(path, "stats")
        if loaded is not None:
            self.data.update(loaded)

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
            if kind in ("match_start", "mp_start", "training_start", "tennis_start", "padel_start"):
                for key in self.KEYS:
                    value = payload.get(key)
                    if value in self.ALLOWED[key]:
                        self._bump(key, value)
        self._save_soon()

    def snapshot(self) -> dict:
        with self.lock:
            return json.loads(json.dumps(self.data))

    def _text(self) -> str:
        return json.dumps(self.data, indent=1)

    def _write(self, text: str) -> None:
        save_json(self.path, text, "stats")


# --------------------------------------------------------------------------- leaderboard

# The trainings with a leaderboard: (lower is better, lowest allowed, highest allowed).
SCORE_DRILLS = {"gates": (True, 3.0, 600.0), "corner": (False, 0, 10), "passing": (False, 0, 60), "keeper": (False, 0, 10)}
SCORE_MODES = ("outdoor", "indoor")
BOARD_SIZE = 10
BOARD_KEEP = 100
# At most this many scores per visitor (hashed address) in ten minutes.
SCORE_RATE = 30


def clean_name(raw: object) -> str:
    """A nickname for the leaderboard: letters, digits, spaces and a few signs, at most 16 long."""
    text = re.sub(r"[^\w .'&-]", "", str(raw or ""), flags=re.UNICODE)
    return re.sub(r"\s+", " ", text).strip()[:16]


def parse_board(key: object) -> tuple[str, str, str] | None:
    parts = str(key or "").split(".")
    if len(parts) != 3:
        return None
    drill, mode, cat = parts
    if drill not in SCORE_DRILLS or mode not in SCORE_MODES or cat not in CATEGORIES:
        return None
    return drill, mode, cat


class Scores(SavesSoon):
    """Each board keeps the best score per name, in data/scores.json."""

    DELAY = 3.0

    def __init__(self, path: Path):
        super().__init__()
        self.path = path
        self.recent: dict[str, list[float]] = {}
        self.boards: dict[str, list[dict]] = {}
        loaded = load_json(path, "scores")
        if loaded is not None:
            self.boards = {k: v for k, v in loaded.items() if parse_board(k) and isinstance(v, list)}

    def top(self, key: str) -> list[dict]:
        board = parse_board(key)
        if not board:
            return []
        with self.lock:
            entries = list(self.boards.get(key, []))
        lower = SCORE_DRILLS[board[0]][0]
        entries.sort(key=lambda e: (e["score"] if lower else -e["score"], e.get("at", 0)))
        return [{"name": e["name"], "score": e["score"]} for e in entries[:BOARD_SIZE]]

    def submit(self, key: object, name: object, score: object, who: str, now: float | None = None) -> bool:
        board = parse_board(key)
        nick = clean_name(name)
        if not board or not nick or isinstance(score, bool) or not isinstance(score, (int, float)):
            return False
        lower, lo, hi = SCORE_DRILLS[board[0]]
        value = round(float(score), 1) if lower else int(score)
        if not (lo <= value <= hi) or (not lower and value != score):
            return False
        now = time.time() if now is None else now
        with self.lock:
            recent = [t for t in self.recent.get(who, []) if now - t < 600]
            if len(recent) >= SCORE_RATE:
                return False
            recent.append(now)
            self.recent[who] = recent
            entries = self.boards.setdefault(str(key), [])
            mine = next((e for e in entries if e["name"].lower() == nick.lower()), None)
            better = mine is None or (value < mine["score"] if lower else value > mine["score"])
            if mine and better:
                mine.update(name=nick, score=value, at=now)
            elif not mine:
                entries.append({"name": nick, "score": value, "at": now})
            entries.sort(key=lambda e: (e["score"] if lower else -e["score"], e.get("at", 0)))
            del entries[BOARD_KEEP:]
        self._save_soon()
        return True

    def _text(self) -> str:
        return json.dumps(self.boards, indent=1)

    def _write(self, text: str) -> None:
        save_json(self.path, text, "scores")


# --------------------------------------------------------------------------- multiplayer hub


class Client:
    def __init__(self, handler: "Handler"):
        self.id = secrets.token_hex(4)
        self.handler = handler
        self.name = "Speler"
        # Has this browser given its name yet (only then is it listed as online)?
        self.named = False
        self.room: str | None = None
        self.send_lock = threading.Lock()
        self.alive = True
        self.last_chat = 0.0
        # Lets this browser take its place back after a lost connection (see Hub.resume).
        self.token = secrets.token_urlsafe(12)
        # Lost its connection during a match: the place is kept until this time (0 = connected).
        self.away_until = 0.0

    def send(self, obj: dict) -> None:
        if not self.alive:
            return
        data = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        try:
            with self.send_lock:
                self.handler.ws_send(data)
        except OSError:
            self.alive = False


# Room modes and how many players each one holds: "versus" is 1 against 1, "duo" teams of up to
# two (2 against 1 or 2 against 2), "coop" 2 to 4 players together against the computer.
ROOM_SIZE = {"versus": 2, "coop": 4, "duo": 4}
# Seconds a player who lost the connection during a match keeps their place.
GRACE = 30.0


class Hub:
    """Lobby, rooms of two to four players, chat, and message relay between room members.

    A room's members are in join order; the first is the host, who runs the match. Each member
    has a team (0 = Gantoise, 1 = the other team). The host is always on team 0.
    """

    def __init__(self):
        self.lock = threading.Lock()
        self.clients: dict[str, Client] = {}
        self.rooms: dict[str, dict] = {}

    # -- helpers (call with lock held)
    def _room_view(self, room: dict) -> dict:
        members = []
        for cid in room["members"]:
            m = self.clients.get(cid)
            if m:
                members.append({"id": m.id, "name": m.name, "team": room["teams"].get(cid, 0), "away": m.away_until > 0})
        return {
            "id": room["id"],
            "mode": room["mode"],
            "game": room["game"],
            "difficulty": room["difficulty"],
            "opponent": room["opponent"],
            "category": room["category"],
            "weather": room.get("weather", "sun"),
            "started": room["started"],
            "size": room["size"],
            "host": members[0] if members else None,
            "members": members,
        }

    def _in_lobby(self, c: Client) -> bool:
        room = self.rooms.get(c.room or "")
        return room is None or len(room["members"]) < 2

    def _team_count(self, room: dict, team: int) -> int:
        return sum(1 for cid in room["members"] if room["teams"].get(cid) == team)

    def _build(self) -> str:
        """The number of the game build being served (site/version.json); "" when there is none."""
        try:
            return str(json.loads((SITE / "version.json").read_text(encoding="utf-8")).get("build") or "")
        except (OSError, ValueError, AttributeError):
            return ""

    def _lobby(self) -> dict:
        rooms = [self._room_view(r) for r in self.rooms.values()]
        # Everyone online by name, with what they are doing: "" (in the lobby), "room" (waiting in
        # a room) or "playing".
        players = []
        for c in self.clients.values():
            if not c.named:
                continue
            room = self.rooms.get(c.room or "")
            players.append({"id": c.id, "name": c.name, "state": "" if room is None else "playing" if room["started"] else "room"})
        return {"t": "lobby", "rooms": rooms, "online": len(self.clients), "players": players, "build": self._build()}

    def _broadcast_lobby(self) -> None:
        msg = self._lobby()
        for c in list(self.clients.values()):
            if not c.room:
                c.send(msg)

    def _send_room(self, room: dict, kind: str = "room") -> None:
        """Tell every member about the room: `you` is host or guest, `seat` their place in it."""
        view = self._room_view(room)
        for seat, cid in enumerate(room["members"]):
            c = self.clients.get(cid)
            if c:
                c.send({"t": kind, "room": view, "you": "host" if seat == 0 else "guest", "seat": seat})

    def _leave(self, c: Client) -> None:
        rid = c.room
        c.room = None
        room = self.rooms.get(rid) if rid else None
        if not room:
            return
        if room["host"] == c.id:
            # Host left: the room closes and everyone else goes back to the lobby.
            del self.rooms[rid]
            for cid in room["members"]:
                other = self.clients.get(cid) if cid != c.id else None
                if other:
                    other.room = None
                    other.send({"t": "closed", "reason": f"{c.name} heeft de kamer verlaten."})
        else:
            if c.id in room["members"]:
                room["members"].remove(c.id)
            room["teams"].pop(c.id, None)
            # Alone in the room: the match is over. With three or four the others play on, and the
            # computer takes over the player who left.
            if len(room["members"]) < 2:
                room["started"] = False
            for cid in room["members"]:
                other = self.clients.get(cid)
                if other:
                    other.send({"t": "peer_left", "name": c.name, "id": c.id})
            self._send_room(room)

    def _can_start(self, room: dict) -> bool:
        """1 against 1: both there. Teams: someone on each team. Together: at least two."""
        if room["mode"] == "duo":
            return self._team_count(room, 0) >= 1 and self._team_count(room, 1) >= 1
        if room["mode"] == "coop":
            return len(room["members"]) >= 2
        return len(room["members"]) == room["size"]

    # -- public
    def add(self, c: Client) -> bool:
        with self.lock:
            if len(self.clients) >= MAX_CLIENTS:
                return False
            self.clients[c.id] = c
        c.send({"t": "welcome", "id": c.id, "token": c.token})
        return True

    def remove(self, c: Client) -> None:
        """The connection closed. In a match the place is kept for GRACE seconds, so the player can
        come back (a lost Wi-Fi, a reload); otherwise, or after that, they leave the room."""
        with self.lock:
            c.alive = False
            if self.clients.get(c.id) is not c:
                # This place was taken back by a new connection (resume): nothing to do.
                return
            room = self.rooms.get(c.room or "")
            if room and room["started"] and c.id in room["members"] and len(room["members"]) >= 2:
                c.away_until = time.time() + GRACE
                for cid in room["members"]:
                    other = self.clients.get(cid)
                    if other and other is not c:
                        other.send({"t": "peer_away", "id": c.id, "name": c.name, "seconds": GRACE})
                timer = threading.Timer(GRACE, self._expire, args=(c,))
                timer.daemon = True
                timer.start()
                return
            self._leave(c)
            self.clients.pop(c.id, None)
            self._broadcast_lobby()

    def _expire(self, c: Client) -> None:
        """The grace time is over and the player did not come back: they leave the room."""
        with self.lock:
            if self.clients.get(c.id) is not c or c.alive:
                return
            c.away_until = 0.0
            self._leave(c)
            self.clients.pop(c.id, None)
            self._broadcast_lobby()

    def resume(self, c: Client, token: object) -> bool:
        """A new connection takes back the place of one that was lost (same id, room and seat).

        The old connection may still look alive here: after a lost Wi-Fi the server only notices
        when it times out. The browser knows better, and only it has the token.
        """
        if not isinstance(token, str) or not token:
            return False
        old = next((o for o in self.clients.values() if o.token == token and o is not c), None)
        room = self.rooms.get(old.room or "") if old else None
        if old is None or room is None or old.id not in room["members"]:
            return False
        old.alive = False
        self.clients.pop(c.id, None)
        c.id, c.name, c.named, c.room, c.token = old.id, old.name, True, old.room, old.token
        c.away_until = 0.0
        self.clients[c.id] = c
        seat = room["members"].index(c.id)
        c.send({"t": "resumed", "id": c.id, "room": self._room_view(room), "you": "host" if seat == 0 else "guest", "seat": seat, "started": room["started"]})
        for cid in room["members"]:
            other = self.clients.get(cid)
            if other and other is not c:
                other.send({"t": "peer_back", "id": c.id, "name": c.name})
        self._send_room(room)
        return True

    def online(self) -> tuple[int, int]:
        with self.lock:
            return len(self.clients), len(self.rooms)

    def available(self, exclude: str = "") -> dict:
        """Who could start a game now, for the little notice on everyone's screen: named players in
        the lobby, or waiting in a room that is not full and has not started. `exclude` is the
        asking browser's own id, so it doesn't count itself. At most three names are given."""
        with self.lock:
            names = []
            for c in self.clients.values():
                if not c.named or c.id == exclude or c.away_until:
                    continue
                room = self.rooms.get(c.room or "")
                if room is None or (not room["started"] and len(room["members"]) < room["size"]):
                    names.append(c.name)
            rooms = sum(1 for r in self.rooms.values() if not r["started"] and len(r["members"]) < r["size"] and r["host"] != exclude)
        return {"count": len(names), "names": names[:3], "rooms": rooms}

    def handle(self, c: Client, msg: dict) -> None:
        t = msg.get("t")
        with self.lock:
            if t == "resume":
                # After a lost connection: back in the match, or (too late) a fresh start in the lobby.
                if not self.resume(c, msg.get("token")):
                    c.name = str(msg.get("name") or c.name).strip()[:16] or "Speler"
                    c.named = True
                    c.send({"t": "resume_failed"})
                    c.send(self._lobby())
                    self._broadcast_lobby()
                return
            if t == "hello":
                name = str(msg.get("name") or "Speler").strip()[:16] or "Speler"
                c.name = name
                c.named = True
                # Everyone in the lobby sees the new name straight away.
                c.send(self._lobby())
                self._broadcast_lobby()
            elif t == "chat":
                text = str(msg.get("text") or "").strip()[:200]
                now = time.time()
                if not text or now - c.last_chat < 0.4:
                    return
                c.last_chat = now
                out = {"t": "chat", "from": c.name, "text": text}
                room = self.rooms.get(c.room or "")
                if room and len(room["members"]) >= 2:
                    for cid in room["members"]:
                        other = self.clients.get(cid)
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
                mode = msg.get("mode") if msg.get("mode") in ROOM_SIZE else "versus"
                game = msg.get("game") if msg.get("game") in ("outdoor", "indoor", "tennis", "padel") else "outdoor"
                size = ROOM_SIZE[mode]
                # Tennis is one against one. Padel: one against one (each with a computer partner),
                # two together against the computer, or teams of up to two.
                if game == "tennis":
                    mode, size = "versus", 2
                elif game == "padel":
                    size = 4 if mode == "duo" else 2
                difficulty = msg.get("difficulty") if msg.get("difficulty") in ("easy", "normal", "hard") else "normal"
                opponent = msg.get("opponent") if msg.get("opponent") in ("leeuwen", "draken", "panters", "zeemeeuwen") else "leeuwen"
                category = msg.get("category") if msg.get("category") in CATEGORIES else "u10"
                weather = msg.get("weather") if msg.get("weather") in WEATHERS else "sun"
                self.rooms[rid] = {
                    "id": rid, "host": c.id, "members": [c.id], "teams": {c.id: 0}, "size": size,
                    "mode": mode, "game": game, "difficulty": difficulty, "opponent": opponent, "category": category, "weather": weather,
                    "started": False,
                }
                c.room = rid
                self._send_room(self.rooms[rid])
                self._broadcast_lobby()
            elif t == "join":
                room = self.rooms.get(str(msg.get("room")))
                if not room or room["started"] or len(room["members"]) >= room["size"] or c.id in room["members"]:
                    c.send({"t": "error", "text": "Deze kamer is vol of bestaat niet meer."})
                    return
                self._leave(c)
                if room["mode"] == "coop":
                    team = 0
                elif room["mode"] == "versus":
                    team = 1
                else:
                    # 2 against 2: the team with fewer players (each team holds two).
                    team = 1 if self._team_count(room, 1) < self._team_count(room, 0) else 0
                room["members"].append(c.id)
                room["teams"][c.id] = team
                c.room = room["id"]
                self._send_room(room)
                self._broadcast_lobby()
            elif t == "team":
                # 2 against 2, before the start: a guest moves to the other team if it has room.
                room = self.rooms.get(c.room or "")
                if not room or room["mode"] != "duo" or room["started"] or room["host"] == c.id:
                    return
                other = 1 - room["teams"].get(c.id, 0)
                if self._team_count(room, other) >= 2:
                    c.send({"t": "error", "text": "Die ploeg is al vol."})
                    return
                room["teams"][c.id] = other
                self._send_room(room)
                self._broadcast_lobby()
            elif t == "leave":
                self._leave(c)
                c.send(self._lobby())
                self._broadcast_lobby()
            elif t == "start":
                room = self.rooms.get(c.room or "")
                if not room or room["host"] != c.id or not self._can_start(room):
                    return
                room["started"] = True
                self._send_room(room, "started")
                self._broadcast_lobby()
            elif t == "relay":
                # The host's messages go to everyone else, a guest's to the host; with `to`, only
                # to that member (voice set-up between two players).
                room = self.rooms.get(c.room or "")
                if not room or c.id not in room["members"]:
                    return
                to = msg.get("to")
                if isinstance(to, str):
                    targets = [to] if to in room["members"] and to != c.id else []
                elif c.id == room["host"]:
                    targets = [cid for cid in room["members"] if cid != c.id]
                else:
                    targets = [room["host"]]
                out = {"t": "relay", "from": c.id, "data": msg.get("data")}
                for cid in targets:
                    other = self.clients.get(cid)
                    if other:
                        other.send(out)
            elif t == "ping":
                # The number is sent back as it came, so the browser can time the round trip.
                c.send({"t": "pong", "n": msg.get("n")})


HUB = Hub()
STATS: Stats | None = None
SCORES: Scores | None = None
SESSIONS: dict[str, float] = {}
FAILED: dict[str, list[float]] = {}


# --------------------------------------------------------------------------- HTTP + WebSocket


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(SITE), **kwargs)

    # The log (journald on the Pi, on its SD card) only gets what is worth reading later: tries to
    # log in to /admin, and requests the server failed on (5xx). Not every page, file, event, score,
    # lobby question or WebSocket: those come by the thousand a day and say nothing. Nor 404s, which
    # are mostly bots probing for /wp-login.php and the like.
    def log_request(self, code="-", size="-"):
        status = getattr(code, "value", code)
        try:
            server_error = int(status) >= 500
        except (TypeError, ValueError):
            server_error = False
        if server_error or (self.command == "POST" and self.path.split("?", 1)[0] in ("/admin", "/admin/")):
            super().log_request(code, size)

    def log_error(self, fmt, *args):
        # send_error() also says "code 404, message File not found" here: only 5xx is kept.
        if args and isinstance(args[0], int) and args[0] < 500:
            return
        super().log_error(fmt, *args)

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
        if path == "/api/scores":
            query = parse_qs(self.path.split("?", 1)[1] if "?" in self.path else "")
            key = (query.get("board") or [""])[0]
            entries = SCORES.top(key) if SCORES and parse_board(key) else []
            body = json.dumps({"board": key, "entries": entries}).encode()
            return self.reply(200, body, "application/json", {"Cache-Control": "no-store"})
        if path == "/api/lobby":
            # Asked every 5 s by every open page (also during a game alone), so it is tiny.
            query = parse_qs(self.path.split("?", 1)[1] if "?" in self.path else "")
            me = (query.get("me") or [""])[0][:16]
            body = json.dumps(HUB.available(me), separators=(",", ":")).encode()
            return self.reply(200, body, "application/json", {"Cache-Control": "no-store"})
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
        if path == "/api/scores":
            try:
                payload = json.loads(body.decode("utf-8") or "{}")
            except ValueError:
                payload = None
            who = hashlib.sha256(self.client_ip().encode()).hexdigest()[:16]
            ok = isinstance(payload, dict) and SCORES is not None and SCORES.submit(payload.get("board"), payload.get("name"), payload.get("score"), who)
            return self.reply(200 if ok else 400, json.dumps({"ok": bool(ok)}).encode(), "application/json")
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
        # As bytes: compare_digest only takes plain-ASCII text, and the password may have é or ü.
        if not secrets.compare_digest(password.encode("utf-8"), ADMIN_PASSWORD.encode("utf-8")):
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
        # Send every message at once. By default small messages are held back to be bundled
        # (Nagle), which adds tens of milliseconds and makes 20 pictures a second arrive in jolts.
        self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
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
    "tennis_start": "Tennis gestart", "padel_start": "Padel gestart",
    "outdoor": "Veldhockey", "indoor": "Zaalhockey", "easy": "Makkelijk", "normal": "Normaal", "hard": "Moeilijk",
    "leeuwen": "Rode Leeuwen", "draken": "Groene Draken", "panters": "Zwarte Panters", "zeemeeuwen": "Oranje Zeemeeuwen",
    "u10": "U10", "u12": "U12",
    "versus": "Tegen elkaar", "coop": "Samen", "duo": "Ploegen",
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
        ("Tennis", ev.get("tennis_start", 0)), ("Padel", ev.get("padel_start", 0)),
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
<div class="card">{table('Spelvorm', s.get('mode', {}))}{table('Leeftijd', s.get('category', {}))}{table('Moeilijkheid', s.get('difficulty', {}))}</div>
<div class="card">{table('Tegenstander', s.get('opponent', {}))}{table('Multiplayer', s.get('multiplayer', {}))}{table('Gebeurtenissen', ev)}</div>
</body></html>"""


# --------------------------------------------------------------------------- main


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        # A browser that goes away mid-request (a phone losing signal, a tab closed, the tunnel
        # dropping an idle connection) is normal. By default each one writes a traceback of about
        # 15 lines to the log; only real errors keep theirs.
        if isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError, socket.timeout)):
            return
        super().handle_error(request, client_address)


def main():
    global SITE, STATS, SCORES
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
    SCORES = Scores(Path(args.data).resolve() / "scores.json")
    server = Server((args.host, args.port), Handler)
    print(f"Field hockey on http://{args.host}:{args.port}/ (WebSocket /ws, admin /admin)", flush=True)
    if not ADMIN_PASSWORD:
        print("HOCKEY_ADMIN_PASSWORD is not set: /admin is switched off.", flush=True)
    # systemd stops the service with SIGTERM (a deploy, a restart, shutting the Pi down). By
    # default Python then stops on the spot and the last few seconds of counts and scores, still
    # waiting to be written, are lost. Leave through the `finally` below instead.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        server.serve_forever()
    finally:
        STATS.flush()
        SCORES.flush()
        print("Stopped; statistics and scores saved.", flush=True)


if __name__ == "__main__":
    main()
