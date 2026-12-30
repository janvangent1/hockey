#!/usr/bin/env python3
"""Serve the field-hockey game, the multiplayer lobby and the admin page.

- Static files: the site Vite built (the game itself runs in the browser).
- /ws: a WebSocket for the multiplayer lobby, rooms, chat, and relaying game and voice
  messages between the players of a room (two to four). One browser (the host) runs the match.
- /api/event: the game reports what is played (mode, difficulty, ...) for the statistics.
- /api/scores: the leaderboard of the trainings (a nickname and a score, nothing else).
- /admin: statistics page, behind a password, with switches for everyone (the glow edition).
- /api/flags: those switches, read by the game when it starts.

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
from collections import deque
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
# The largest form or JSON a browser may send (POST).
MAX_BODY = 16 * 1024
# Age categories the game knows (src/sim/category.ts).
CATEGORIES = ("u10", "u12", "senior", "u10g", "u12g", "women")
WEATHERS = ("sun", "cloudy", "dusk", "rain", "night", "nightrain")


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


class Flags:
    """Switches the admin turns on or off for everyone, kept in flags.json.

    - glow: the "glow-in-the-dark" edition. Once a year Gantoise holds an indoor tournament in a
      dark hall under blacklights, everyone in fluo. While it is on, the game offers "Fluo" next
      to field and hall, and the start page shows the news with the tournament.
    """

    NAMES = ("glow",)

    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.Lock()
        loaded = load_json(path, "flags") or {}
        self.values = {n: bool(loaded.get(n)) for n in self.NAMES}

    def get(self) -> dict:
        with self.lock:
            return dict(self.values)

    def set(self, name: str, on: bool) -> bool:
        if name not in self.NAMES:
            return False
        with self.lock:
            self.values[name] = bool(on)
            text = json.dumps(self.values)
        save_json(self.path, text, "flags")
        return True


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

    KEYS = ("mode", "category", "difficulty", "opponent", "multiplayer", "drill")
    STARTS = ("match_start", "training_start", "mp_start", "tennis_start", "padel_start")
    ALLOWED = {
        "type": {"match_start", "training_start", "mp_start", "match_end", "goal", "tennis_start", "padel_start"},
        "mode": {"outdoor", "indoor"},
        "category": set(CATEGORIES),
        "difficulty": {"easy", "normal", "hard"},
        "opponent": {"leeuwen", "draken", "panters", "zeemeeuwen"},
        "multiplayer": {"versus", "coop", "duo"},
        "drill": {"gates", "corner", "passing", "keeper", "shootout"},
    }

    def __init__(self, path: Path):
        super().__init__()
        self.path = path
        self.salt = secrets.token_hex(16)
        self.seen: dict[str, set[str]] = {}
        self.data = {"visits": {}, "visitors": {}, "bots": {}, "agents": {}, "events": {}, "mode": {}, "category": {}, "difficulty": {}, "opponent": {}, "multiplayer": {}, "drill": {}, "daily": {}, "since": date.today().isoformat()}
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
                if kind["device"] != "bot":
                    # The hour on the Pi's clock, for "when do they play".
                    hours = day.setdefault("hour", {})
                    hour = f"{time.localtime().tm_hour:02d}"
                    hours[hour] = int(hours.get(hour, 0)) + 1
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
        today = date.today().isoformat()
        with self.lock:
            self._bump("events", kind)
            # The same counts per day as well ("goal", "mode.indoor", ...), for the last AGENT_DAYS days.
            daily = self.data.setdefault("daily", {})
            if today not in daily:
                cutoff = (date.today() - timedelta(days=AGENT_DAYS)).isoformat()
                for old in [d for d in daily if d < cutoff]:
                    del daily[old]
            day = daily.setdefault(today, {})
            day[kind] = int(day.get(kind, 0)) + 1
            if kind in self.STARTS:
                for key in self.KEYS:
                    value = payload.get(key)
                    if value in self.ALLOWED[key]:
                        self._bump(key, value)
                        day[f"{key}.{value}"] = int(day.get(f"{key}.{value}", 0)) + 1
            if kind == "mp_start":
                # Online hockey says field or hall; online tennis and padel don't.
                game = "hockey" if payload.get("mode") in self.ALLOWED["mode"] else "racket"
                self._bump("mp_game", game)
                day[f"mp_game.{game}"] = int(day.get(f"mp_game.{game}", 0)) + 1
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

    def summary(self) -> list[dict]:
        """Every board with names on it, in the game's order: how many names, and the top three."""
        with self.lock:
            sizes = {k: len(v) for k, v in self.boards.items() if v}
        order = {d: i for i, d in enumerate(SCORE_DRILLS)}
        keys = sorted(sizes, key=lambda k: (order[k.split(".")[0]], SCORE_MODES.index(k.split(".")[1]), CATEGORIES.index(k.split(".")[2])))
        return [{"board": k, "names": sizes[k], "top": self.top(k)[:3]} for k in keys]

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


# Bytes waiting to go out to one browser. A browser that stops reading (a phone gone to sleep, a
# connection that hangs) makes this grow; past this much (some 7 s of match pictures) it is cut
# off, and it can take its place back with Hub.resume.
MAX_BACKLOG = 512 * 1024


class Client:
    """One browser on the WebSocket.

    With `queued`, `send` only puts the message in an outbox and a writer thread (`write_loop`)
    sends it. That way the hub never waits on a slow browser while it holds its lock, which would
    stall the lobby, the chat and every match on the server. Without `queued` (the tests), a
    message goes out at once.
    """

    def __init__(self, handler: "Handler", queued: bool = False):
        self.id = secrets.token_hex(4)
        self.handler = handler
        self.queued = queued
        self.outbox: deque[bytes] = deque()
        self.backlog = 0
        self.wake = threading.Condition()
        # The hub it joined (Hub.add), and whether the hub has already heard it is gone.
        self.hub: Hub | None = None
        self.removed = False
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
        if not self.queued:
            try:
                with self.send_lock:
                    self.handler.ws_send(data)
            except OSError:
                self.alive = False
            return
        with self.wake:
            if self.backlog + len(data) > MAX_BACKLOG:
                # Not reading any more: cut it off instead of piling up messages for it.
                self.outbox.clear()
                self.backlog = 0
                self._drop()
                return
            self.outbox.append(data)
            self.backlog += len(data)
            self.wake.notify()

    def _drop(self) -> None:
        """Close the connection and tell the hub at once, as for any lost connection (Hub.remove).

        The hub hears it on its own thread: this may be called with the hub's lock held. The
        reading loop ends too, but on some systems only at its timeout, so the hub doesn't wait.
        """
        if not self.alive:
            return
        self.alive = False
        self.wake.notify_all()
        self.handler.ws_drop()
        if self.hub is not None:
            threading.Thread(target=self.hub.remove, args=(self,), daemon=True).start()

    def stop(self) -> None:
        """The connection is over: the writer thread ends."""
        with self.wake:
            self.alive = False
            self.wake.notify_all()

    def write_loop(self) -> None:
        """Writer thread: sends what is in the outbox, in order, without holding the hub's lock."""
        while True:
            with self.wake:
                while self.alive and not self.outbox:
                    self.wake.wait()
                if not self.alive:
                    return
                batch = list(self.outbox)
                self.outbox.clear()
                self.backlog = 0
            try:
                for data in batch:
                    self.handler.ws_send(data)
            except OSError:
                with self.wake:
                    self._drop()
                return


# Room modes and how many players each one holds: "versus" is 1 against 1, "duo" teams of up to
# two (2 against 1 or 2 against 2), "coop" 2 to 4 players together against the computer.
ROOM_SIZE = {"versus": 2, "coop": 4, "duo": 4}
# Seconds a player who lost the connection during a match keeps their place.
GRACE = 30.0


class Hub:
    """Lobby, rooms of two to four players, chat, and message relay between room members.

    A room's members are in join order; the first is the host, who runs the match. Each member
    has a team (0 = Gantoise, 1 = the other team). The host is always on team 0; in a teams room
    the host may move a guest to either team. Every guest presses "Klaar" (ready) before the host
    can start; a guest who changes team, or is moved, has to press it again.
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
                members.append({
                    "id": m.id, "name": m.name, "team": room["teams"].get(cid, 0), "away": m.away_until > 0,
                    "ready": cid == room["host"] or cid in room["ready"],
                })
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
            room["ready"].discard(c.id)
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
        """1 against 1: both there. Teams and together: at least two. Every guest has pressed Klaar.

        In a teams room the players may all pick Gantoise: they then play together against the
        computer (the game decides that from the teams).
        """
        if not all(cid == room["host"] or cid in room["ready"] for cid in room["members"]):
            return False
        if room["mode"] in ("duo", "coop"):
            return len(room["members"]) >= 2
        return len(room["members"]) == room["size"]

    # -- public
    def add(self, c: Client) -> bool:
        with self.lock:
            if len(self.clients) >= MAX_CLIENTS:
                return False
            self.clients[c.id] = c
            c.hub = self
        c.send({"t": "welcome", "id": c.id, "token": c.token})
        return True

    def remove(self, c: Client) -> None:
        """The connection closed. In a match the place is kept for GRACE seconds, so the player can
        come back (a lost Wi-Fi, a reload); otherwise, or after that, they leave the room.

        Heard once per connection: a browser cut off for not reading (Client._drop) is reported
        at once, and again when its reading loop ends."""
        with self.lock:
            c.alive = False
            if c.removed:
                return
            c.removed = True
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
                category = msg.get("category") if msg.get("category") in CATEGORIES else "senior"
                weather = msg.get("weather") if msg.get("weather") in WEATHERS else "sun"
                self.rooms[rid] = {
                    "id": rid, "host": c.id, "members": [c.id], "teams": {c.id: 0}, "ready": set(), "size": size,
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
                # A teams room, before the start: a guest moves to the other team if it has room,
                # or the host moves a guest (`id`) there. Either way that guest is no longer ready.
                room = self.rooms.get(c.room or "")
                if not room or room["mode"] != "duo" or room["started"]:
                    return
                who = c.id
                if room["host"] == c.id:
                    who = msg.get("id")
                    if not isinstance(who, str) or who == c.id or who not in room["members"]:
                        return
                elif "id" in msg:
                    return
                other = 1 - room["teams"].get(who, 0)
                if self._team_count(room, other) >= 2:
                    c.send({"t": "error", "text": "Die ploeg is al vol."})
                    return
                room["teams"][who] = other
                room["ready"].discard(who)
                self._send_room(room)
                self._broadcast_lobby()
            elif t == "ready":
                # A guest, before the start: ready to play (or not after all).
                room = self.rooms.get(c.room or "")
                if not room or room["started"] or room["host"] == c.id or c.id not in room["members"]:
                    return
                if msg.get("on") is False:
                    room["ready"].discard(c.id)
                else:
                    room["ready"].add(c.id)
                self._send_room(room)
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
FLAGS: Flags | None = None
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
        if path == "/api/flags":
            body = json.dumps(FLAGS.get() if FLAGS else {n: False for n in Flags.NAMES}).encode()
            return self.reply(200, body, "application/json", {"Cache-Control": "no-store"})
        if path in ("/admin", "/admin/"):
            return self.admin_page()
        if path in ("/", "/index.html") and STATS:
            STATS.visit(self.client_ip(), self.headers.get("User-Agent", ""))
        return super().do_GET()

    def send_head(self):
        """Static files. A 3D model with a compressed copy beside it (male.glb.gz, made by the build)
        is sent compressed to browsers that take it: 40% less to download."""
        path = self.path.split("?", 1)[0]
        zipped = self.translate_path(path) + ".gz"
        if not path.endswith(".glb") or "gzip" not in self.headers.get("Accept-Encoding", "") or not os.path.isfile(zipped):
            return super().send_head()
        handle = open(zipped, "rb")
        try:
            info = os.fstat(handle.fileno())
            modified = self.date_time_string(int(info.st_mtime))
            if self.headers.get("If-Modified-Since") == modified:
                handle.close()
                self.send_response(304)
                self.end_headers()
                return None
            self.send_response(200)
            self.send_header("Content-Type", "model/gltf-binary")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Length", str(info.st_size))
            self.send_header("Last-Modified", modified)
            self.end_headers()
            return handle
        except BaseException:
            handle.close()
            raise

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        # The body must be read whole, or not at all: whatever stays behind on a kept-alive
        # connection would be taken for the next request (the tunnel shares connections).
        if self.headers.get("Transfer-Encoding"):
            return self.refuse(411, b"Length required")
        lengths = self.headers.get_all("Content-Length") or ["0"]
        if len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,12}", lengths[0].strip()):
            return self.refuse(400, b"Bad request")
        length = int(lengths[0])
        if length > MAX_BODY:
            return self.refuse(413, b"Too large")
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
            form = parse_qs(body.decode("utf-8", "replace"))
            # A switch on the admin page (only when logged in; the cookie is SameSite=Strict, so
            # another site can't send this for the admin).
            if "flag" in form:
                if ADMIN_PASSWORD and self.session_ok() and FLAGS:
                    FLAGS.set(form["flag"][0], form.get("on", ["0"])[0] == "1")
                    print(f"admin: {form['flag'][0]} set to {form.get('on', ['0'])[0]}", flush=True)
                return self.reply(303, b"", "text/plain", {"Location": "/admin"})
            return self.admin_login(body)
        return self.reply(404, b"Not found", "text/plain")

    def parse_request(self) -> bool:
        ok = super().parse_request()
        # Only a POST has a body here. One sent along with another request is never read, so that
        # connection is not used again (see do_POST).
        if ok and self.command != "POST" and (self.headers.get("Transfer-Encoding") or self.headers.get("Content-Length", "0").strip() != "0"):
            self.close_connection = True
        return ok

    def refuse(self, code: int, text: bytes) -> None:
        """Turn a request down without reading its body, and close the connection."""
        self.close_connection = True
        self.reply(code, text, "text/plain", {"Connection": "close"})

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
        boards = SCORES.summary() if SCORES else []
        query = parse_qs(self.path.split("?", 1)[1] if "?" in self.path else "")
        period = (query.get("periode") or ["30"])[0]
        page = stats_html(stats, online, rooms, period, boards, flags=FLAGS.get() if FLAGS else None)
        self.reply(200, page.encode(), "text/html; charset=utf-8", {"Cache-Control": "no-store"})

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
        client = Client(self, queued=True)
        writer = threading.Thread(target=client.write_loop, daemon=True)
        writer.start()
        if not HUB.add(client):
            client.stop()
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
            client.stop()

    def ws_drop(self) -> None:
        """Cut the connection off (from any thread): a blocked read or write on it fails at once."""
        try:
            self.connection.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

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

# Colours of the statistics page. The five series colours are checked for colour-blind readers
# against the card colour (dataviz palette validator, dark mode, surface #13233f). A series keeps
# its colour everywhere on the page: "Telefoon" is always orange, "Training" always orange too, but
# never in the same chart.
BLUE, ORANGE, AQUA, YELLOW, MAGENTA = "#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b"
UNKNOWN = "#5d6f8f"

STYLE = """
:root{--page:#0b1629;--card:#13233f;--raise:#1b3054;--ink:#eef2f8;--ink2:#9fb0c8;--grid:#21375b;--base:#3a5580;--accent:#ffd45e;--good:#53c556;--bad:#ff8a80}
*{box-sizing:border-box}
body{font:14px/1.45 "Segoe UI",system-ui,-apple-system,sans-serif;background:var(--page);color:var(--ink);margin:0;padding:22px 16px 40px}
.wrap{max-width:1100px;margin:0 auto}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px 20px;margin-bottom:16px}
h1{font-size:22px;margin:0;font-weight:700;letter-spacing:-.01em} h1 b{color:var(--accent)}
.sub{color:var(--ink2);font-size:12.5px;margin-top:2px}
.tools{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.live{display:inline-flex;align-items:center;gap:8px;background:var(--card);border-radius:999px;padding:7px 14px;font-size:13px;white-space:nowrap}
.live i{width:8px;height:8px;border-radius:50%;background:var(--ink2)} .live.on i{background:var(--good);box-shadow:0 0 0 3px rgba(83,197,86,.18)}
nav{display:flex;gap:2px;background:var(--card);border-radius:10px;padding:3px}
nav a{color:var(--ink2);text-decoration:none;padding:6px 12px;border-radius:8px;font-size:13px;white-space:nowrap}
nav a:hover{color:var(--ink);background:rgba(255,255,255,.04)} nav a.on{background:var(--raise);color:var(--ink);font-weight:600}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:12px}
.kpi{background:var(--card);border-radius:12px;padding:14px 16px}
.kpi .k{color:var(--ink2);font-size:12.5px} .kpi .v{font-size:30px;font-weight:650;line-height:1.1;margin:6px 0 4px}
.kpi .d{font-size:12px;color:var(--ink2)} .kpi .x{font-size:12px;color:var(--ink2);margin-top:2px}
.up{color:var(--good)!important} .down{color:var(--bad)!important}
.card{background:var(--card);border-radius:12px;padding:16px 18px 14px;margin-bottom:12px;min-width:0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:12px;margin-bottom:12px}
.grid .card{margin:0}
.grid.two{grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))}
h2{font-size:15px;margin:0;font-weight:650}
h3{font-size:12px;margin:22px 0 8px;color:var(--ink2);text-transform:uppercase;letter-spacing:.08em;font-weight:600}
.note{color:var(--ink2);font-size:12.5px;margin:2px 0 12px}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12.5px;color:var(--ink2);margin:-4px 0 12px}
.legend span{display:inline-flex;align-items:center;gap:6px} .legend i{width:10px;height:10px;border-radius:2px}
.empty{color:var(--ink2);font-size:13px;padding:26px 0;text-align:center}
.cc{padding-left:34px}
.plot{position:relative;height:var(--h,180px);border-bottom:1px solid var(--base)}
.gl{position:absolute;left:0;right:0;border-top:1px solid var(--grid);height:0}
.gl span{position:absolute;right:100%;margin-right:8px;transform:translateY(-50%);font-size:11px;color:var(--ink2);font-variant-numeric:tabular-nums}
.cols{position:absolute;inset:0;display:flex;gap:2px}
.col{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:flex-end;border-radius:4px 4px 0 0;outline:none;cursor:default}
.col:hover,.col:focus-visible{background:rgba(255,255,255,.06)}
.col:hover .st,.col:focus-visible .st{filter:brightness(1.18)}
.st{display:flex;flex-direction:column-reverse;width:100%;max-width:24px;margin:0 auto;border-radius:4px 4px 0 0;overflow:hidden}
.st i{display:block;min-height:2px} .st i+i{border-bottom:2px solid var(--card);min-height:4px}
.xax{position:relative;height:20px}
.xax span{position:absolute;top:5px;font-size:11px;color:var(--ink2);transform:translateX(-50%);white-space:nowrap}
.rank{display:grid;grid-template-columns:minmax(70px,auto) 1fr auto auto;gap:7px 10px;align-items:center;font-size:13px}
.rank .l{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:150px}
.rank .t{height:10px} .rank .t i{display:block;height:100%;border-radius:0 4px 4px 0;min-width:2px}
.rank .n{text-align:right;font-variant-numeric:tabular-nums} .rank .p{text-align:right;color:var(--ink2);font-variant-numeric:tabular-nums;min-width:36px}
table{border-collapse:collapse;width:100%;font-size:13px}
th{color:var(--ink2);font-weight:600;font-size:12px;text-align:left}
td,th{padding:6px 8px;border-bottom:1px solid var(--grid);white-space:nowrap}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
tr.we td:first-child{color:var(--accent)}
.scroll{overflow-x:auto}
details summary{cursor:pointer;font-weight:650;font-size:15px}
details[open] summary{margin-bottom:12px}
.split{border-top:1px solid var(--grid);margin:10px 0}
.medal{display:inline-block;min-width:18px;color:var(--ink2);font-variant-numeric:tabular-nums}
footer{color:var(--ink2);font-size:12px;margin-top:18px;line-height:1.6}
#tip{position:fixed;z-index:9;pointer-events:none;background:#0a1426;border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:8px 10px;font-size:12.5px;box-shadow:0 6px 20px rgba(0,0,0,.4);min-width:140px}
#tip b{display:block;font-weight:600;color:var(--ink2);margin-bottom:4px}
#tip .r{display:flex;align-items:center;gap:8px;line-height:1.6}
#tip .r i{width:12px;height:2px;border-radius:1px;flex:none} #tip .r strong{min-width:22px;text-align:right;font-variant-numeric:tabular-nums}
#tip .r span{color:var(--ink2)} #tip .f{border-top:1px solid var(--grid);margin-top:4px;padding-top:4px;color:var(--ink2)}
.login{max-width:360px;margin:12vh auto 0}
.login input{font:inherit;font-size:16px;padding:9px 12px;border-radius:8px;border:1px solid var(--base);background:var(--page);color:var(--ink);width:100%;margin:10px 0}
.login button{font:inherit;font-size:15px;padding:9px 18px;border-radius:8px;border:none;background:var(--accent);color:#1b1400;font-weight:700;cursor:pointer}
.msg{color:var(--bad)}
.info{background:var(--card);border-left:3px solid var(--accent);border-radius:8px;padding:9px 14px;margin:0 0 12px;font-size:13px;color:var(--ink2)} .info a{color:var(--ink)}
@media (max-width:560px){body{padding:14px 10px 30px} h1{font-size:19px} .kpis{grid-template-columns:1fr 1fr;gap:8px} .kpi{padding:12px} .kpi .v{font-size:24px}
 .card{padding:14px 12px 12px} nav a{padding:6px 9px} .cc{padding-left:28px} .rank .l{max-width:110px}}
.flag{display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:15px}
.flag b{color:var(--ink2)} .flag b.on{color:var(--good)}
.flag button{font:inherit;font-size:14px;padding:7px 16px;border-radius:8px;border:none;background:var(--accent);color:#1b1400;font-weight:700;cursor:pointer}
"""

# Shows the numbers of a column or row in a small box, on hover, tap and keyboard focus. Every value
# is also in the table at the bottom of the page. Text goes in with textContent only.
SCRIPT = """
const tip=document.getElementById('tip');
function show(el,x,y){
  let d; try{d=JSON.parse(el.dataset.tip)}catch(e){return}
  tip.replaceChildren();
  const h=document.createElement('b'); h.textContent=d.t; tip.append(h);
  for(const [label,value,color] of d.r){
    const r=document.createElement('div'); r.className='r';
    const k=document.createElement('i'); k.style.background=color||'transparent';
    const v=document.createElement('strong'); v.textContent=value;
    const l=document.createElement('span'); l.textContent=label;
    r.append(k,v,l); tip.append(r);
  }
  if(d.f){const f=document.createElement('div'); f.className='f'; f.textContent=d.f; tip.append(f)}
  tip.hidden=false;
  const w=tip.offsetWidth, hh=tip.offsetHeight;
  let left=x+14, top=y-hh-12;
  if(left+w>innerWidth-8) left=x-w-14;
  if(left<8) left=8;
  if(top<8) top=y+16;
  tip.style.left=left+'px'; tip.style.top=top+'px';
}
function hide(){tip.hidden=true}
document.addEventListener('pointermove',e=>{const el=e.target.closest('[data-tip]'); el?show(el,e.clientX,e.clientY):hide()});
document.addEventListener('pointerdown',e=>{const el=e.target.closest('[data-tip]'); el?show(el,e.clientX,e.clientY):hide()});
document.addEventListener('focusin',e=>{const el=e.target.closest('[data-tip]'); if(!el) return hide(); const r=el.getBoundingClientRect(); show(el,r.left+r.width/2,r.top)});
document.addEventListener('scroll',hide,{passive:true});
// Fresh numbers every minute, unless the page is hidden or the reader is looking at something.
setInterval(()=>{if(document.visibilityState==='visible'&&tip.hidden&&!document.querySelector('details[open]')) location.reload()},60000);
"""

LABELS = {
    "match_start": "Wedstrijd", "training_start": "Training", "mp_start": "Online", "tennis_start": "Tennis", "padel_start": "Padel",
    "outdoor": "Veld", "indoor": "Zaal", "easy": "Makkelijk", "normal": "Normaal", "hard": "Moeilijk",
    "leeuwen": "Rode Leeuwen", "draken": "Groene Draken", "panters": "Zwarte Panters", "zeemeeuwen": "Oranje Zeemeeuwen",
    "u10": "U10 jongens", "u12": "U12 jongens", "senior": "Heren", "u10g": "U10 meisjes", "u12g": "U12 meisjes", "women": "Dames",
    "versus": "Tegen elkaar", "coop": "Samen tegen de computer", "duo": "Twee tegen twee",
    "gates": "Poortjes", "corner": "Strafcorner", "passing": "Passen", "keeper": "Keeper", "shootout": "Shoot-out",
    "phone": "Telefoon", "tablet": "Tablet", "desktop": "Computer", "tv": "Tv", "other": "Anders", "unknown": "Onbekend",
}
# A game's sort and its colour, in the same order in the chart, the legend and the lists.
PLAYS = (("match_start", BLUE), ("training_start", ORANGE), ("mp_start", AQUA), ("tennis_start", YELLOW), ("padel_start", MAGENTA))
DEVICES = (("desktop", BLUE), ("phone", ORANGE), ("tablet", AQUA), ("other", YELLOW), ("unknown", UNKNOWN))
PERIODS = (("7", 7, "7 dagen"), ("30", 30, "30 dagen"), ("90", 90, "90 dagen"), ("alles", 0, "Alles"))
WEEKDAYS = ("ma", "di", "wo", "do", "vr", "za", "zo")
MONTHS = ("jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec")
# How a training score reads on the leaderboard summary.
SCORE_TEXT = {"gates": "{} s", "corner": "{}/10", "passing": "{} passes", "keeper": "{}/10 gered"}


def admin_html(message: str = "", form: bool = True) -> str:
    msg = f'<p class="msg">{html.escape(message)}</p>' if message else ""
    login = '<form method="post" action="/admin"><input type="password" name="password" placeholder="Wachtwoord" autofocus><button>Inloggen</button></form>' if form else ""
    return f"""<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Gantoise Hockey · admin</title><style>{STYLE}</style></head><body><div class="card login">
<h1><b>Gantoise</b> Hockey</h1><p class="sub">Statistieken · alleen voor beheer</p>{msg}
{login}
</div></body></html>"""


def num(n: float, digits: int = 0) -> str:
    """A number the Dutch way: 1.234 and 2,5."""
    text = f"{n:,.{digits}f}"
    return text.replace(",", " ").replace(".", ",").replace(" ", ".")


def pct(part: float, whole: float) -> str:
    return f"{round(100 * part / whole)}%" if whole else "—"


def day_name(d: date, long: bool = False) -> str:
    return f"{WEEKDAYS[d.weekday()]} {d.day} {MONTHS[d.month - 1]}{f' {d.year}' if long else ''}"


def tip(title: str, rows: list, foot: str = "") -> str:
    """The data-tip attribute: a title, rows of (label, value, colour) and a footer."""
    data = {"t": title, "r": rows}
    if foot:
        data["f"] = foot
    return html.escape(json.dumps(data, separators=(",", ":")), quote=True)


def nice_top(value: float) -> tuple[float, float]:
    """A round top for the y axis and its step: 0, 5, 10, 15 rather than 0, 4.3, 8.6, 12.9."""
    if value <= 0:
        return 1, 1
    for step in (1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000):
        if value / step <= 4:
            return step * -(-value // step), step
    step = 10 ** len(str(int(value / 4)))
    return step * -(-value // step), step


def column_chart(cols: list[dict], series: tuple, height: int = 180, every: int = 1) -> str:
    """Stacked columns in plain HTML (so it scales to any width without stretching the text).

    cols: [{"label": x-axis text or "", "tip": data-tip, "values": {series key: number}}]
    series: ((key, colour), ...), bottom first.
    """
    if not any(sum(c["values"].values()) for c in cols):
        return "<p class='empty'>Nog geen gegevens in deze periode.</p>"
    top, step = nice_top(max(sum(c["values"].values()) for c in cols))
    lines = "".join(
        f"<div class='gl' style='bottom:{100 * v / top:.3f}%'><span>{num(v)}</span></div>"
        for v in [step * i for i in range(int(top // step) + 1)]
    )
    bars = []
    for c in cols:
        total = sum(c["values"].values())
        segs = "".join(
            f"<i style='height:{100 * c['values'].get(key, 0) / total:.3f}%;background:{colour}'></i>"
            for key, colour in series if c["values"].get(key, 0) > 0
        ) if total else ""
        bars.append(f"<div class='col' tabindex='0' data-tip=\"{c['tip']}\"><div class='st' style='height:{100 * total / top:.3f}%'>{segs}</div></div>")
    n = len(cols)
    labels = "".join(
        f"<span style='left:{100 * (i + 0.5) / n:.3f}%'>{html.escape(c['label'])}</span>"
        for i, c in enumerate(cols) if c["label"] and i % every == 0
    )
    return f"<div class='cc'><div class='plot' style='--h:{height}px'>{lines}<div class='cols'>{''.join(bars)}</div></div><div class='xax'>{labels}</div></div>"


def legend(items: list[tuple[str, str]]) -> str:
    return "<div class='legend'>" + "".join(f"<span><i style='background:{c}'></i>{html.escape(t)}</span>" for t, c in items) + "</div>"


def ranked(counts: dict, colours: dict | None = None, order: tuple | None = None, keep: int = 6) -> str:
    """A list of bars with count and share. Sorted by count, or in a fixed order (ages, levels)."""
    counts = {k: int(v) for k, v in counts.items() if int(v) > 0}
    if not counts:
        return "<p class='empty'>Nog geen gegevens.</p>"
    items = [(k, counts[k]) for k in order if k in counts] if order else sorted(counts.items(), key=lambda kv: -kv[1])
    if not order and len(items) > keep:
        rest = sum(v for _, v in items[keep - 1:])
        items = items[:keep - 1] + [("other", rest)]
    total = sum(counts.values())
    most = max(v for _, v in items)
    rows = []
    for key, value in items:
        colour = (colours or {}).get(key, BLUE)
        label = LABELS.get(key, key)
        rows.append(
            f"<span class='l' title='{html.escape(label)}'>{html.escape(label)}</span>"
            f"<span class='t'><i style='width:{100 * value / most:.1f}%;background:{colour}'></i></span>"
            f"<span class='n'>{num(value)}</span><span class='p'>{pct(value, total)}</span>"
        )
    return "<div class='rank'>" + "".join(rows) + "</div>"


def card(title: str, body: str, note: str = "") -> str:
    note_html = f"<p class='note'>{note}</p>" if note else "<div style='height:12px'></div>"
    return f"<div class='card'><h2>{html.escape(title)}</h2>{note_html}{body}</div>"


def sum_days(source: dict, days: list[str]) -> dict:
    out: dict[str, int] = {}
    for d in days:
        for k, v in source.get(d, {}).items():
            if isinstance(v, (int, float)):
                out[k] = out.get(k, 0) + int(v)
    return out


def agent_totals(agents: dict, days: list[str], group: str) -> dict:
    """Sum one group (device, browser, os, hour) over the given days, without bots."""
    out: dict[str, int] = {}
    for d in days:
        for k, v in agents.get(d, {}).get(group, {}).items():
            if k != "bot":
                out[k] = out.get(k, 0) + int(v)
    return out


def split(flat: dict, key: str) -> dict:
    """{"mode.indoor": 3, "goal": 2} -> {"indoor": 3} for key "mode"."""
    return {k.split(".", 1)[1]: v for k, v in flat.items() if k.startswith(key + ".")}


def played(events: dict) -> int:
    return sum(int(events.get(k, 0)) for k, _ in PLAYS)


def delta(now: int, before: int | None, words: str) -> str:
    if before is None:
        return "<div class='d'>&nbsp;</div>"
    if before == 0:
        return f"<div class='d'>{words}: 0</div>" if now == 0 else f"<div class='d'><span class='up'>▲ nieuw</span> · {words}: 0</div>"
    change = round(100 * (now - before) / before)
    if change == 0:
        return f"<div class='d'>= gelijk aan {words}</div>"
    arrow, cls = ("▲", "up") if change > 0 else ("▼", "down")
    return f"<div class='d'><span class='{cls}'>{arrow} {abs(change)}%</span> t.o.v. {words}</div>"


def flags_html(flags: dict | None) -> str:
    """The switches for everyone, at the top of the admin page."""
    if flags is None:
        return ""
    on = bool(flags.get("glow"))
    state = "<b class='on'>AAN</b>" if on else "<b>UIT</b>"
    button = "Zet uit" if on else "Zet aan"
    form = (
        "<form method='post' action='/admin' class='flag'><input type='hidden' name='flag' value='glow'>"
        f"<input type='hidden' name='on' value='{'0' if on else '1'}'>"
        f"<span>Glow-in-the-dark (fluo in de zaal): {state}</span><button>{button}</button></form>"
    )
    return card("Fluo-editie", form, "Aan: in het menu kan iedereen <i>Fluo</i> kiezen (de zaal in het donker onder blacklights, alles in fluo), en de startpagina toont het nieuws met het glow-in-the-dark toernooi.")


def stats_html(s: dict, online: int, rooms: int, period: str = "30", boards: list | None = None, today: date | None = None, flags: dict | None = None) -> str:
    today = today or date.today()
    visits = s.get("visits", {})
    visitors = s.get("visitors", {})
    bots = s.get("bots", {})
    agents = s.get("agents", {})
    daily = s.get("daily", {})
    events_total = s.get("events", {})

    # -- the days shown: the chosen period, but never before the first day with data
    known = [d for d in visits if re.fullmatch(r"\d{4}-\d\d-\d\d", d)]
    first = min([str(s.get("since") or today.isoformat())] + known)
    try:
        first_day = min(date.fromisoformat(first), today)
    except ValueError:
        first_day = today
    if period not in {p for p, _, _ in PERIODS}:
        period = "30"
    length = dict((p, n) for p, n, _ in PERIODS)[period]
    start = first_day if length == 0 else max(first_day, today - timedelta(days=length - 1))
    span = (today - start).days + 1
    days = [(start + timedelta(days=i)).isoformat() for i in range(span)]
    # The period before, the same length, to compare with: only when there is data for all of it.
    prev = [(start - timedelta(days=span - i)).isoformat() for i in range(span)] if length and (start - timedelta(days=span)) >= first_day else None
    words = f"vorige {span} dagen" if prev else ""

    # -- what was played: per day from the daily counts, or all time from the totals
    daily_first = min(daily) if daily else None
    # A period that reaches back to the first day with data (a young site, or "Alles") covers
    # everything: the totals are then exactly its numbers, also from before the days were kept.
    all_time = start == first_day
    if all_time:
        ev = dict(events_total)
        choices = {k: dict(s.get(k, {})) for k in ("mode", "category", "difficulty", "opponent", "multiplayer", "drill", "mp_game")}
        games_note = ""
    else:
        flat = sum_days(daily, days)
        ev = {k: v for k, v in flat.items() if "." not in k}
        choices = {k: split(flat, k) for k in ("mode", "category", "difficulty", "opponent", "multiplayer", "drill", "mp_game")}
        games_note = "" if daily_first and daily_first <= days[0] else (
            f"Spelgegevens worden per dag bijgehouden sinds {day_name(date.fromisoformat(daily_first))}. " if daily_first else
            "Spelgegevens worden vanaf nu per dag bijgehouden. "
        ) + "Kies <a href='?periode=alles'>Alles</a> voor de totalen sinds het begin."
    prev_ev = None
    if prev and daily_first and daily_first <= prev[0]:
        prev_ev = {k: v for k, v in sum_days(daily, prev).items() if "." not in k}

    # -- headline numbers
    n_visitors = sum(int(visitors.get(d, 0)) for d in days)
    n_visits = sum(int(visits.get(d, 0)) for d in days)
    p_visitors = sum(int(visitors.get(d, 0)) for d in prev) if prev else None
    p_visits = sum(int(visits.get(d, 0)) for d in prev) if prev else None
    n_played = played(ev)
    # Online hockey apart from online tennis and padel; older totals don't tell them apart.
    hockey_online = int(choices["mp_game"].get("hockey", 0)) if choices["mp_game"] else int(ev.get("mp_start", 0))
    n_matches = int(ev.get("match_start", 0)) + hockey_online
    n_goals = int(ev.get("goal", 0))
    n_online = int(ev.get("mp_start", 0))
    p_matches = None
    if prev_ev is not None:
        p_flat = sum_days(daily, prev)
        p_matches = int(prev_ev.get("match_start", 0)) + int(split(p_flat, "mp_game").get("hockey", 0))
    today_iso, yesterday_iso = today.isoformat(), (today - timedelta(days=1)).isoformat()
    tiles = [
        ("Bezoekers", n_visitors, delta(n_visitors, p_visitors, words), f"vandaag {num(int(visitors.get(today_iso, 0)))} · gisteren {num(int(visitors.get(yesterday_iso, 0)))}"),
        ("Bezoeken", n_visits, delta(n_visits, p_visits, words), f"{num(n_visits / n_visitors, 1)} per bezoeker" if n_visitors else ""),
        ("Spellen gestart", n_played, delta(n_played, played(prev_ev) if prev_ev is not None else None, words), f"{num(n_played / n_visitors, 1)} per bezoeker" if n_visitors else ""),
        ("Hockeywedstrijden", n_matches, delta(n_matches, p_matches, words), f"{pct(min(int(ev.get('match_end', 0)), n_matches), n_matches)} uitgespeeld" if n_matches else ""),
        ("Doelpunten", n_goals, delta(n_goals, prev_ev.get("goal", 0) if prev_ev is not None else None, words), f"{num(n_goals / n_matches, 1)} per wedstrijd" if n_matches else ""),
        ("Online gespeeld", n_online, delta(n_online, prev_ev.get("mp_start", 0) if prev_ev is not None else None, words), f"{pct(n_online, n_played)} van alle spellen" if n_played else ""),
    ]
    if not all_time and not (daily_first and daily_first <= days[0]):
        # Part of this period was before games were counted per day: a number would be too low.
        tiles[2:] = [(k, None, "<div class='d'>nog niet per dag bekend</div>", "") for k, _, _, _ in tiles[2:]]
    kpi_html = "".join(f"<div class='kpi'><div class='k'>{k}</div><div class='v'>{'—' if v is None else num(v)}</div>{d}<div class='x'>{x or '&nbsp;'}</div></div>" for k, v, d, x in tiles)

    # -- columns per day, or per week when the period is long
    weekly = span > 92
    def week(d: str) -> date:
        day = date.fromisoformat(d)
        return day - timedelta(days=day.weekday())

    groups: list[list[str]] = []
    for d in days:
        if weekly and groups and week(groups[-1][0]) == week(d):
            groups[-1].append(d)
        else:
            groups.append([d])
    every = max(1, -(-len(groups) // 8))

    def group_title(g: list[str]) -> str:
        a, b = date.fromisoformat(g[0]), date.fromisoformat(g[-1])
        return day_name(a, True) if len(g) == 1 else f"week van {day_name(a)} tot {day_name(b)}"

    def group_label(g: list[str]) -> str:
        a = date.fromisoformat(g[0])
        return f"{a.day}/{a.month}"

    device_names = {"desktop", "phone", "tablet"}
    visit_cols, play_cols = [], []
    used_devices, used_plays = set(), set()
    for g in groups:
        dev = agent_totals(agents, g, "device")
        values = {k: dev.get(k, 0) for k in device_names}
        values["other"] = sum(v for k, v in dev.items() if k not in device_names)
        seen = sum(int(visitors.get(d, 0)) for d in g)
        values["unknown"] = max(0, seen - sum(values.values()))  # days before devices were counted
        used_devices |= {k for k, v in values.items() if v}
        rows = [(LABELS[k], num(values[k]), c) for k, c in DEVICES if values.get(k)]
        foot = f"{num(sum(int(visits.get(d, 0)) for d in g))} bezoeken · {num(sum(int(bots.get(d, 0)) for d in g))} bots"
        visit_cols.append({"label": group_label(g), "values": values,
                           "tip": tip(group_title(g), rows + [("totaal", num(seen), "")] if len(rows) > 1 else rows or [("bezoekers", "0", "")], foot)})
        pe = {k: v for k, v in sum_days(daily, g).items() if "." not in k}
        pvalues = {k: int(pe.get(k, 0)) for k, _ in PLAYS}
        used_plays |= {k for k, v in pvalues.items() if v}
        prow = [(LABELS[k], num(pvalues[k]), c) for k, c in PLAYS if pvalues[k]]
        pfoot = f"{num(int(pe.get('goal', 0)))} doelpunten · {num(int(pe.get('match_end', 0)))} uitgespeeld" if pe.get("match_start") or pe.get("goal") else ""
        play_cols.append({"label": group_label(g), "values": pvalues, "tip": tip(group_title(g), prow or [("gespeeld", "0", "")], pfoot)})

    unit = "week" if weekly else "dag"
    visit_card = card(
        f"Bezoekers per {unit}",
        legend([(LABELS[k], c) for k, c in DEVICES if k in used_devices]) + column_chart(visit_cols, DEVICES, 200, every),
        "Unieke bezoekers per dag, naar toestel. Bots en linkvoorbeelden (WhatsApp, …) tellen niet mee.",
    )
    play_note = "Elke gestarte wedstrijd, training, online wedstrijd, tennis- of padelpartij."
    if not daily_first or daily_first > days[0]:
        play_note += f" Per dag bijgehouden sinds {day_name(date.fromisoformat(daily_first))}." if daily_first else " Wordt vanaf nu per dag bijgehouden."
    play_card = card(
        f"Gespeeld per {unit}",
        legend([(LABELS[k], c) for k, c in PLAYS if k in used_plays]) + column_chart(play_cols, PLAYS, 160, every),
        play_note,
    )

    # -- when: hour of the day and day of the week
    agent_days = [d for d in days if d in agents]
    hours = agent_totals(agents, agent_days, "hour")
    hour_cols = [{"label": f"{h}u" if h % 6 == 0 else "", "values": {"v": int(hours.get(f"{h:02d}", 0))},
                  "tip": tip(f"{h}:00 – {h}:59", [("bezoekers", num(int(hours.get(f'{h:02d}', 0))), BLUE)])} for h in range(24)]
    peak = max(range(24), key=lambda h: int(hours.get(f"{h:02d}", 0))) if hours else None
    hour_note = f"Unieke bezoekers per uur (klok van de Pi). Drukst rond {peak}:00." if peak is not None and hours.get(f"{peak:02d}") else "Unieke bezoekers per uur (klok van de Pi)."
    per_weekday: list[list[int]] = [[] for _ in range(7)]
    for d in days:
        per_weekday[date.fromisoformat(d).weekday()].append(int(visitors.get(d, 0)))
    week_cols = []
    for i, values in enumerate(per_weekday):
        avg = sum(values) / len(values) if values else 0
        week_cols.append({"label": WEEKDAYS[i], "values": {"v": avg},
                          "tip": tip(["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"][i],
                                     [("bezoekers gemiddeld", num(avg, 1), BLUE)], f"over {len(values)} {'dag' if len(values) == 1 else 'dagen'}")})
    when = (
        "<div class='grid two'>"
        + card("Per uur", column_chart(hour_cols, (("v", BLUE),), 130, 1) if hours else "<p class='empty'>Wordt vanaf nu bijgehouden.</p>", hour_note)
        + card("Per weekdag", column_chart(week_cols, (("v", BLUE),), 130, 1), "Gemiddeld aantal unieke bezoekers op die dag.")
        + "</div>"
    )

    # -- what is played
    play_counts = {k: int(ev.get(k, 0)) for k, _ in PLAYS}
    total_note = "Sinds het begin." if all_time else ""
    what = "<div class='grid'>" + "".join([
        card("Soort spel", ranked(play_counts, dict(PLAYS), tuple(k for k, _ in PLAYS)), total_note or "Gestarte spellen in deze periode."),
        card("Veld of zaal · leeftijd", ranked(choices["mode"], order=("outdoor", "indoor")) + "<div class='split'></div>" + ranked(choices["category"], order=CATEGORIES),
             "Wedstrijden en trainingen, alleen en online."),
        card("Niveau", ranked(choices["difficulty"], order=("easy", "normal", "hard")), "Ook bij tennis en padel."),
        card("Trainingen", ranked(choices["drill"], order=("gates", "corner", "passing", "keeper", "shootout")), "Welke training gekozen werd."),
        card("Tegenstander", ranked(choices["opponent"]), "Bij wedstrijden tegen de computer."),
        card("Samen online", ranked(choices["multiplayer"], order=("versus", "duo", "coop")), "Soort online kamer."),
    ]) + "</div>"

    # -- devices (at most 90 days are kept)
    device_counts = agent_totals(agents, agent_days, "device")
    devices_shown = {k if k in device_names else "other": 0 for k in device_counts}
    for k, v in device_counts.items():
        devices_shown[k if k in device_names else "other"] += v
    agent_note = "Unieke bezoekers" + (" van de laatste 90 dagen" if length == 0 or length > 90 else "") + "."
    who = "<div class='grid'>" + "".join([
        card("Toestel", ranked(devices_shown, dict(DEVICES)), agent_note + " iPads tonen zich vaak als Mac."),
        card("Browser", ranked(agent_totals(agents, agent_days, "browser")), agent_note),
        card("Besturingssysteem", ranked(agent_totals(agents, agent_days, "os")), agent_note),
    ]) + "</div>"

    # -- leaderboards
    if boards:
        rows = []
        for b in boards:
            drill, mode, cat = b["board"].split(".")
            fmt = SCORE_TEXT.get(drill, "{}")
            best = " &nbsp; ".join(
                f"<span class='medal'>{i + 1}.</span>{html.escape(e['name'])} <span style='color:var(--ink2)'>{html.escape(fmt.format(num(e['score'], 1) if drill == 'gates' else num(e['score'])))}</span>"
                for i, e in enumerate(b["top"])
            )
            rows.append(f"<tr><td>{LABELS.get(drill, drill)}</td><td>{LABELS[mode]}</td><td>{LABELS[cat]}</td><td class='n'>{b['names']}</td><td>{best}</td></tr>")
        boards_html = card("Klassementen", "<div class='scroll'><table><tr><th>Training</th><th>Veld/zaal</th><th>Leeftijd</th><th class='n'>Namen</th><th>Top 3</th></tr>" + "".join(rows) + "</table></div>",
                           "De klassementen van de trainingen, sinds het begin.")
    else:
        boards_html = card("Klassementen", "<p class='empty'>Nog niemand op een klassement.</p>", "De klassementen van de trainingen.")

    # -- every number per day, newest first
    table_rows = []
    for d in reversed(days):
        dd = date.fromisoformat(d)
        dev = agent_totals(agents, [d], "device")
        pe = daily.get(d, {})
        cells = [int(visitors.get(d, 0)), int(visits.get(d, 0)), int(bots.get(d, 0)), dev.get("desktop", 0), dev.get("phone", 0), dev.get("tablet", 0)]
        cells += [int(pe.get(k, 0)) for k, _ in PLAYS] + [int(pe.get("goal", 0))]
        table_rows.append(f"<tr{' class=we' if dd.weekday() >= 5 else ''}><td>{day_name(dd)}</td>" + "".join(f"<td class='n'>{num(c) if c else '·'}</td>" for c in cells) + "</tr>")
    heads = ["Bezoekers", "Bezoeken", "Bots", "Computer", "Telefoon", "Tablet"] + [LABELS[k] for k, _ in PLAYS] + ["Doelpunten"]
    table_html = (
        "<div class='card'><details><summary>Alle cijfers per dag</summary><div class='scroll'><table><tr><th>Dag</th>"
        + "".join(f"<th class='n'>{h}</th>" for h in heads) + "</tr>" + "".join(table_rows) + "</table></div></details></div>"
    )

    nav = "".join(f"<a href='?periode={p}'{' class=on' if p == period else ''}>{t}</a>" for p, _, t in PERIODS)
    live_text = f"{online} online" + (f" · {rooms} open {'kamer' if rooms == 1 else 'kamers'}" if rooms else "")
    shown = f"{day_name(date.fromisoformat(days[0]))} – {day_name(today)}" if span > 1 else day_name(today)
    since_text = f"gegevens sinds {first_day.day} {MONTHS[first_day.month - 1]} {first_day.year}"
    return f"""<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Gantoise Hockey · statistieken</title><style>{STYLE}</style></head><body><div class="wrap">
<header><div><h1><b>Gantoise</b> Hockey · statistieken</h1><div class="sub">{shown} · {since_text} · bijgewerkt {time.strftime('%H:%M')}</div></div>
<div class="tools"><span class="live{' on' if online else ''}"><i></i>{live_text}</span><nav>{nav}</nav></div></header>
{flags_html(flags)}<div class="kpis">{kpi_html}</div>{f"<p class='info'>{games_note}</p>" if games_note else ""}
{visit_card}{play_card}
<h3>Wanneer</h3>{when}
<h3>Wat wordt er gespeeld</h3>{what}
<h3>Toestellen</h3>{who}
<h3>Trainingen</h3>{boards_html}
{table_html}
<footer>Bezoekers worden anoniem geteld: per dag een versleutelde code die de volgende dag niet meer te herkennen is, geen IP-adressen.
Een bezoeker die op twee dagen komt, telt twee keer. Bezoeken = elke keer dat de pagina geladen wordt. De pagina ververst elke minuut.</footer>
</div><div id="tip" hidden></div><script>{SCRIPT}</script></body></html>"""


# --------------------------------------------------------------------------- main


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # Connections that may wait to be accepted. The default (5) is too few when several browsers
    # open the game at once: files then failed to load.
    request_queue_size = 128

    def handle_error(self, request, client_address):
        # A browser that goes away mid-request (a phone losing signal, a tab closed, the tunnel
        # dropping an idle connection) is normal. By default each one writes a traceback of about
        # 15 lines to the log; only real errors keep theirs.
        if isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError, socket.timeout)):
            return
        super().handle_error(request, client_address)


def main():
    global SITE, STATS, SCORES, FLAGS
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
    FLAGS = Flags(Path(args.data).resolve() / "flags.json")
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
