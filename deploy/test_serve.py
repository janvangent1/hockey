"""Tests for the game server: the training leaderboard and getting back into a match after a lost
connection. Run with: python -m unittest discover -s deploy -p "test_*.py"
"""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
from pathlib import Path

import serve


class FakeHandler:
    """Stands in for the WebSocket: keeps what the server sends."""

    def __init__(self):
        self.sent: list[dict] = []

    def ws_send(self, data: bytes) -> None:
        self.sent.append(json.loads(data))

    def ws_drop(self) -> None:
        pass

    def of(self, kind: str) -> list[dict]:
        return [m for m in self.sent if m.get("t") == kind]


def connect(hub: serve.Hub, name: str) -> serve.Client:
    c = serve.Client(FakeHandler())
    hub.add(c)
    hub.handle(c, {"t": "hello", "name": name})
    return c


class StuckHandler(FakeHandler):
    """A browser that has stopped reading: every write hangs until it is let go or cut off."""

    def __init__(self):
        super().__init__()
        self.release = threading.Event()
        self.writing = threading.Event()
        self.dropped = False

    def ws_send(self, data: bytes) -> None:
        self.writing.set()
        self.release.wait(5)
        if self.dropped:
            raise OSError("connection cut off")
        super().ws_send(data)

    def ws_drop(self) -> None:
        self.dropped = True
        self.release.set()


class QueuedSendTest(unittest.TestCase):
    """A browser that stops reading must not hold up the rest of the server."""

    def setUp(self):
        self.hub = serve.Hub()
        self.threads: list[threading.Thread] = []

    def tearDown(self):
        for c in list(self.hub.clients.values()):
            if isinstance(c.handler, StuckHandler):
                c.handler.release.set()
            c.stop()
        for t in self.threads:
            t.join(2)

    def queued(self, handler: FakeHandler, name: str) -> serve.Client:
        c = serve.Client(handler, queued=True)
        t = threading.Thread(target=c.write_loop, daemon=True)
        t.start()
        self.threads.append(t)
        self.hub.add(c)
        self.hub.handle(c, {"t": "hello", "name": name})
        return c

    def wait_for(self, check, seconds: float = 2.0) -> bool:
        end = threading.Event()
        for _ in range(int(seconds / 0.01)):
            if check():
                return True
            end.wait(0.01)
        return check()

    def test_stuck_browser_does_not_hold_up_the_others(self):
        stuck = self.queued(StuckHandler(), "Slaap")
        self.assertTrue(stuck.handler.writing.wait(2))  # its writer now hangs on the first message
        other = self.queued(FakeHandler(), "Wakker")
        done = threading.Event()

        def chat():
            for i in range(5):
                self.hub.handle(other, {"t": "chat", "text": f"hallo {i}"})
                other.last_chat = 0.0
            done.set()

        threading.Thread(target=chat, daemon=True).start()
        self.assertTrue(done.wait(2), "the hub waited on the stuck browser")
        self.assertTrue(self.wait_for(lambda: len(other.handler.of("chat")) == 5))
        self.assertEqual([m["text"] for m in other.handler.of("chat")], [f"hallo {i}" for i in range(5)])

    def test_messages_arrive_in_order_once_it_reads_again(self):
        stuck = self.queued(StuckHandler(), "Traag")
        self.assertTrue(stuck.handler.writing.wait(2))
        for n in range(20):
            stuck.send({"t": "pong", "n": n})
        stuck.handler.release.set()
        self.assertTrue(self.wait_for(lambda: len(stuck.handler.of("pong")) == 20))
        self.assertEqual([m["n"] for m in stuck.handler.of("pong")], list(range(20)))
        self.assertTrue(stuck.alive)

    def test_browser_that_stops_reading_is_cut_off_and_can_come_back(self):
        # The grace timer for the lost player is not left running after the test.
        real = serve.threading.Timer
        timers: list[threading.Timer] = []

        def timer(*args, **kwargs):
            timers.append(real(*args, **kwargs))
            return timers[-1]

        serve.threading.Timer = timer  # type: ignore[assignment]
        try:
            host = self.queued(FakeHandler(), "Host")
            stuck = self.queued(StuckHandler(), "Gast")
            self.hub.handle(host, {"t": "create", "mode": "versus", "game": "outdoor"})
            room = next(iter(self.hub.rooms.values()))
            self.hub.handle(stuck, {"t": "join", "room": room["id"]})
            self.hub.handle(stuck, {"t": "ready"})
            self.hub.handle(host, {"t": "start"})
            self.assertTrue(stuck.handler.writing.wait(2))
            picture = {"p": [1.23] * 4000}  # some 20 KB, more than a real match picture
            for _ in range(serve.MAX_BACKLOG // 20000 + 2):
                self.hub.handle(host, {"t": "relay", "data": picture})
            self.assertTrue(stuck.handler.dropped)
            self.assertFalse(stuck.alive)
            self.assertEqual(stuck.backlog, 0)
            # The hub hears it by itself, as a lost connection: the place is kept for a while.
            self.assertTrue(self.wait_for(lambda: bool(host.handler.of("peer_away"))))
            # Its reading loop ending later changes nothing.
            self.hub.remove(stuck)
            self.assertEqual(len(host.handler.of("peer_away")), 1)
            back = serve.Client(FakeHandler())
            self.hub.add(back)
            self.hub.handle(back, {"t": "resume", "token": stuck.token})
            self.assertTrue(back.handler.of("resumed"))
        finally:
            serve.threading.Timer = real  # type: ignore[assignment]
            for t in timers:
                t.cancel()


class ScoresTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.scores = serve.Scores(Path(self.dir.name) / "scores.json")

    def tearDown(self):
        if self.scores.timer:
            self.scores.timer.cancel()
        self.dir.cleanup()

    def test_keeps_best_per_name(self):
        key = "corner.outdoor.u10"
        self.assertTrue(self.scores.submit(key, "Lotte", 4, "a"))
        self.assertTrue(self.scores.submit(key, "lotte", 3, "a"))
        self.assertTrue(self.scores.submit(key, "Lotte", 7, "a"))
        self.assertTrue(self.scores.submit(key, "Mila", 5, "b"))
        self.assertEqual(self.scores.top(key), [{"name": "Lotte", "score": 7}, {"name": "Mila", "score": 5}])

    def test_gates_lower_is_better(self):
        key = "gates.indoor.u12"
        self.scores.submit(key, "A", 21.34, "a")
        self.scores.submit(key, "B", 18.0, "b")
        self.scores.submit(key, "A", 25.0, "a")
        self.assertEqual(self.scores.top(key), [{"name": "B", "score": 18.0}, {"name": "A", "score": 21.3}])

    def test_rejects_nonsense(self):
        self.assertFalse(self.scores.submit("corner.outdoor.u10", "X", 11, "a"))
        self.assertFalse(self.scores.submit("corner.outdoor.u10", "X", 2.5, "a"))
        self.assertFalse(self.scores.submit("corner.outdoor.u10", "X", True, "a"))
        self.assertFalse(self.scores.submit("corner.outdoor.u10", "<>", 3, "a"))
        self.assertFalse(self.scores.submit("shootout.outdoor.u10", "X", 3, "a"))
        self.assertFalse(self.scores.submit("corner.moon.u10", "X", 3, "a"))
        self.assertFalse(self.scores.submit("gates.outdoor.u10", "X", 1.0, "a"))
        self.assertEqual(self.scores.top("corner.outdoor.u10"), [])

    def test_names_are_cleaned(self):
        self.assertEqual(serve.clean_name("  Jan   <script>de  Vries!!  "), "Jan scriptde Vri")
        self.assertEqual(serve.clean_name(None), "")

    def test_rate_limited(self):
        key = "passing.outdoor.senior"
        for i in range(serve.SCORE_RATE):
            self.assertTrue(self.scores.submit(key, f"P{i}", i, "same", now=1000.0))
        self.assertFalse(self.scores.submit(key, "late", 3, "same", now=1001.0))
        self.assertTrue(self.scores.submit(key, "later", 3, "same", now=1700.0))

    def test_top_ten_only(self):
        key = "keeper.outdoor.u10"
        for i in range(15):
            self.scores.submit(key, f"P{i}", i % 11, f"w{i}")
        self.assertEqual(len(self.scores.top(key)), serve.BOARD_SIZE)


class ResumeTest(unittest.TestCase):
    def setUp(self):
        self.timers: list[threading.Timer] = []
        real = threading.Timer

        def timer(*args, **kwargs):
            t = real(*args, **kwargs)
            self.timers.append(t)
            return t

        serve.threading.Timer = timer  # type: ignore[assignment]
        self.real_timer = real
        self.hub = serve.Hub()
        self.host = connect(self.hub, "Host")
        self.guest = connect(self.hub, "Gast")
        self.hub.handle(self.host, {"t": "create", "mode": "versus", "game": "outdoor", "weather": "rain", "category": "senior"})
        room = next(iter(self.hub.rooms.values()))
        self.hub.handle(self.guest, {"t": "join", "room": room["id"]})
        self.hub.handle(self.guest, {"t": "ready"})
        self.hub.handle(self.host, {"t": "start"})
        self.room = room

    def tearDown(self):
        for t in self.timers:
            t.cancel()
        serve.threading.Timer = self.real_timer  # type: ignore[assignment]

    def test_room_keeps_weather_and_senior(self):
        self.assertEqual(self.room["weather"], "rain")
        self.assertEqual(self.room["category"], "senior")

    def test_lost_guest_keeps_place_and_comes_back(self):
        token = self.guest.token
        gid = self.guest.id
        self.hub.remove(self.guest)
        self.assertIn(gid, self.room["members"], "the place is kept")
        self.assertTrue(self.host.handler.of("peer_away"))
        self.assertFalse(self.host.handler.of("peer_left"))
        back = serve.Client(FakeHandler())
        self.hub.add(back)
        self.hub.handle(back, {"t": "resume", "token": token, "name": "Gast"})
        self.assertEqual(back.id, gid)
        resumed = back.handler.of("resumed")
        self.assertTrue(resumed and resumed[0]["you"] == "guest" and resumed[0]["seat"] == 1)
        self.assertTrue(self.host.handler.of("peer_back"))
        # The old connection closing late changes nothing.
        self.hub.remove(self.guest)
        self.assertIn(gid, self.room["members"])

    def test_resume_while_old_connection_still_looks_alive(self):
        back = serve.Client(FakeHandler())
        self.hub.add(back)
        self.hub.handle(back, {"t": "resume", "token": self.guest.token})
        self.assertEqual(back.id, self.guest.id)
        self.assertFalse(self.guest.alive)

    def test_too_late(self):
        gid = self.guest.id
        self.hub.remove(self.guest)
        self.hub._expire(self.guest)
        self.assertNotIn(gid, self.room["members"])
        self.assertTrue(self.host.handler.of("peer_left"))
        back = serve.Client(FakeHandler())
        self.hub.add(back)
        self.hub.handle(back, {"t": "resume", "token": self.guest.token, "name": "Gast"})
        self.assertTrue(back.handler.of("resume_failed"))
        self.assertNotEqual(back.id, gid)

    def test_wrong_token(self):
        back = serve.Client(FakeHandler())
        self.hub.add(back)
        self.hub.handle(back, {"t": "resume", "token": "nope"})
        self.assertTrue(back.handler.of("resume_failed"))

    def test_lost_host_closes_after_grace(self):
        self.hub.remove(self.host)
        self.assertIn(self.room["id"], self.hub.rooms, "the room waits for the maker")
        self.hub._expire(self.host)
        self.assertNotIn(self.room["id"], self.hub.rooms)
        self.assertTrue(self.guest.handler.of("closed"))

    def test_not_started_leaves_at_once(self):
        hub = serve.Hub()
        a = connect(hub, "A")
        b = connect(hub, "B")
        hub.handle(a, {"t": "create", "mode": "versus"})
        room = next(iter(hub.rooms.values()))
        hub.handle(b, {"t": "join", "room": room["id"]})
        hub.remove(b)
        self.assertNotIn(b.id, room["members"])


class TeamsRoomTest(unittest.TestCase):
    """Teams rooms: on opposite teams, or everyone with Gantoise against the computer; every guest
    presses Klaar first, and the host may move a guest to the other team."""

    def setUp(self):
        self.hub = serve.Hub()
        self.host = connect(self.hub, "Host")
        self.guest = connect(self.hub, "Gast")
        self.hub.handle(self.host, {"t": "create", "mode": "duo", "game": "outdoor"})
        self.room = next(iter(self.hub.rooms.values()))
        self.hub.handle(self.guest, {"t": "join", "room": self.room["id"]})

    def test_opposite_teams_can_start(self):
        self.assertEqual(self.room["teams"][self.guest.id], 1)
        self.hub.handle(self.guest, {"t": "ready"})
        self.hub.handle(self.host, {"t": "start"})
        self.assertTrue(self.room["started"])

    def test_both_with_gantoise_can_start(self):
        self.hub.handle(self.guest, {"t": "team"})
        self.assertEqual(self.room["teams"][self.guest.id], 0)
        self.hub.handle(self.guest, {"t": "ready"})
        self.hub.handle(self.host, {"t": "start"})
        self.assertTrue(self.room["started"])
        self.assertTrue(self.guest.handler.of("started"))

    def test_guest_not_ready_cannot_start(self):
        self.hub.handle(self.host, {"t": "start"})
        self.assertFalse(self.room["started"])
        view = self.guest.handler.of("room")[-1]["room"]
        self.assertEqual([m["ready"] for m in view["members"]], [True, False])
        # Ready, then not after all.
        self.hub.handle(self.guest, {"t": "ready"})
        self.hub.handle(self.guest, {"t": "ready", "on": False})
        self.hub.handle(self.host, {"t": "start"})
        self.assertFalse(self.room["started"])

    def test_changing_team_undoes_ready(self):
        self.hub.handle(self.guest, {"t": "ready"})
        self.hub.handle(self.guest, {"t": "team"})
        self.hub.handle(self.host, {"t": "start"})
        self.assertFalse(self.room["started"])

    def test_host_moves_a_guest(self):
        self.hub.handle(self.guest, {"t": "ready"})
        self.hub.handle(self.host, {"t": "team", "id": self.guest.id})
        self.assertEqual(self.room["teams"][self.guest.id], 0)
        self.assertNotIn(self.guest.id, self.room["ready"])
        # The host stays with Gantoise; a guest cannot move someone else.
        self.hub.handle(self.host, {"t": "team", "id": self.host.id})
        self.assertEqual(self.room["teams"][self.host.id], 0)
        self.hub.handle(self.guest, {"t": "team", "id": self.host.id})
        self.assertEqual(self.room["teams"][self.host.id], 0)

    def test_alone_cannot_start(self):
        hub = serve.Hub()
        a = connect(hub, "A")
        hub.handle(a, {"t": "create", "mode": "duo", "game": "outdoor"})
        room = next(iter(hub.rooms.values()))
        hub.handle(a, {"t": "start"})
        self.assertFalse(room["started"])


class AvailableTest(unittest.TestCase):
    """The notice "someone is waiting online" on every page."""

    def test_counts_lobby_and_open_rooms_not_matches(self):
        hub = serve.Hub()
        lou = connect(hub, "Lou")
        self.assertEqual(hub.available(), {"count": 1, "names": ["Lou"], "rooms": 0})
        hub.handle(lou, {"t": "create", "mode": "versus", "game": "outdoor"})
        self.assertEqual(hub.available(), {"count": 1, "names": ["Lou"], "rooms": 1})
        # The asking browser doesn't count itself (nor its own room).
        self.assertEqual(hub.available(lou.id), {"count": 0, "names": [], "rooms": 0})
        # Once the room is full and playing, nobody is waiting any more.
        mo = connect(hub, "Mo")
        hub.handle(mo, {"t": "join", "room": lou.room})
        hub.handle(mo, {"t": "ready"})
        hub.handle(lou, {"t": "start"})
        self.assertEqual(hub.available(), {"count": 0, "names": [], "rooms": 0})

    def test_unnamed_browsers_are_not_counted(self):
        hub = serve.Hub()
        hub.add(serve.Client(FakeHandler()))
        self.assertEqual(hub.available()["count"], 0)

    def test_at_most_three_names(self):
        hub = serve.Hub()
        for name in ("A", "B", "C", "D", "E"):
            connect(hub, name)
        got = hub.available()
        self.assertEqual(got["count"], 5)
        self.assertEqual(len(got["names"]), 3)


class AdminPasswordTest(unittest.TestCase):
    """The deployer writes the password base64-encoded, so any character works."""

    def read(self, env):
        from unittest import mock

        with mock.patch.dict("os.environ", env, clear=True):
            return serve.admin_password_from_env()

    def test_base64_with_awkward_characters(self):
        import base64

        password = 'a b"c\'d$e\\f`g é'
        encoded = base64.b64encode(password.encode("utf-8")).decode("ascii")
        self.assertEqual(self.read({"HOCKEY_ADMIN_PASSWORD_B64": encoded}), password)

    def test_plain_variable_still_works(self):
        self.assertEqual(self.read({"HOCKEY_ADMIN_PASSWORD": "kort"}), "kort")

    def test_bad_base64_falls_back_to_plain(self):
        self.assertEqual(self.read({"HOCKEY_ADMIN_PASSWORD_B64": "!!!", "HOCKEY_ADMIN_PASSWORD": "x"}), "x")

    def test_none_set_means_off(self):
        self.assertEqual(self.read({}), "")


class SavedDataTest(unittest.TestCase):
    """Statistics and scores survive a restart, and a damaged file is never overwritten."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = Path(self.dir.name)

    def tearDown(self):
        self.dir.cleanup()

    def test_flush_writes_pending_counts_at_once(self):
        stats = serve.Stats(self.path / "stats.json")
        stats.event({"type": "match_start", "mode": "indoor"})
        self.assertFalse((self.path / "stats.json").exists())  # still waiting a few seconds
        stats.flush()
        again = serve.Stats(self.path / "stats.json")
        self.assertEqual(again.data["events"]["match_start"], 1)
        self.assertEqual(again.data["mode"]["indoor"], 1)

    def test_flush_writes_pending_scores_at_once(self):
        scores = serve.Scores(self.path / "scores.json")
        self.assertTrue(scores.submit("corner.outdoor.u10", "Lou", 7, "x"))
        scores.flush()
        self.assertEqual(serve.Scores(self.path / "scores.json").top("corner.outdoor.u10"), [{"name": "Lou", "score": 7}])

    def test_flush_without_changes_writes_nothing(self):
        serve.Stats(self.path / "stats.json").flush()
        self.assertFalse((self.path / "stats.json").exists())

    def test_damaged_file_is_kept_aside(self):
        (self.path / "stats.json").write_text('{"events": {"match_start": 41', encoding="utf-8")
        stats = serve.Stats(self.path / "stats.json")
        self.assertEqual(stats.data["events"], {})
        aside = list(self.path.glob("stats.json.broken-*"))
        self.assertEqual(len(aside), 1)
        self.assertIn("41", aside[0].read_text(encoding="utf-8"))
        stats.event({"type": "goal"})
        stats.flush()
        self.assertEqual(len(list(self.path.glob("stats.json.broken-*"))), 1)


class StatsPageTest(unittest.TestCase):
    """The admin page: counts per day and hour are kept, and every period renders."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.stats = serve.Stats(Path(self.dir.name) / "stats.json")

    def tearDown(self):
        self.stats.flush()
        self.dir.cleanup()

    def test_events_are_also_counted_per_day(self):
        today = serve.date.today().isoformat()
        self.stats.event({"type": "training_start", "mode": "indoor", "drill": "keeper"})
        self.stats.event({"type": "mp_start", "multiplayer": "versus"})  # online tennis: no mode
        self.stats.event({"type": "goal"})
        day = self.stats.data["daily"][today]
        self.assertEqual(day["training_start"], 1)
        self.assertEqual(day["mode.indoor"], 1)
        self.assertEqual(day["drill.keeper"], 1)
        self.assertEqual(day["mp_game.racket"], 1)
        self.assertEqual(day["goal"], 1)
        self.assertEqual(self.stats.data["drill"], {"keeper": 1})

    def test_old_days_are_dropped(self):
        old = (serve.date.today() - serve.timedelta(days=serve.AGENT_DAYS + 5)).isoformat()
        self.stats.data["daily"] = {old: {"goal": 3}}
        self.stats.event({"type": "goal"})
        self.assertNotIn(old, self.stats.data["daily"])
        self.assertEqual(self.stats.data["events"]["goal"], 1)

    def test_visitor_hour_is_counted_but_not_for_bots(self):
        self.stats.visit("1.2.3.4", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1")
        self.stats.visit("5.6.7.8", "Googlebot/2.1")
        day = self.stats.data["agents"][serve.date.today().isoformat()]
        self.assertEqual(sum(day["hour"].values()), 1)

    def test_every_period_renders(self):
        for i in range(3):
            self.stats.visit(f"10.0.0.{i}", "Mozilla/5.0 (Windows NT 10.0) Chrome/120")
        self.stats.event({"type": "match_start", "mode": "outdoor", "category": "u10", "opponent": "draken"})
        self.stats.event({"type": "goal"})
        boards = [{"board": "gates.outdoor.u10", "names": 2, "top": [{"name": "Lou <b>", "score": 21.4}]}]
        for period in ("7", "30", "90", "alles", "nonsense"):
            page = serve.stats_html(self.stats.snapshot(), 2, 1, period, boards)
            self.assertIn("Bezoekers per dag", page)
            self.assertIn("Lou &lt;b&gt;", page)  # names are escaped
            self.assertNotIn("Lou <b>", page)

    def test_empty_statistics_render(self):
        page = serve.stats_html({}, 0, 0)
        self.assertIn("Nog geen gegevens", page)

    def test_long_period_is_shown_per_week(self):
        start = serve.date.today() - serve.timedelta(days=200)
        s = {"since": start.isoformat(), "visitors": {start.isoformat(): 4}, "visits": {start.isoformat(): 5}}
        page = serve.stats_html(s, 0, 0, "alles")
        self.assertIn("Bezoekers per week", page)

    def test_young_site_uses_totals_for_a_period_reaching_its_start(self):
        since = (serve.date.today() - serve.timedelta(days=12)).isoformat()
        s = {"since": since, "visitors": {since: 5}, "visits": {since: 9}, "events": {"match_start": 40}}
        tile = lambda page: page.split("Spellen gestart</div><div class='v'>", 1)[1].split("<", 1)[0]
        self.assertEqual(tile(serve.stats_html(s, 0, 0, "30")), "40")  # the 30 days hold all 12
        self.assertEqual(tile(serve.stats_html(s, 0, 0, "7")), "—")  # not known per day yet

    def test_dutch_numbers(self):
        self.assertEqual(serve.num(1234), "1.234")
        self.assertEqual(serve.num(2.5, 1), "2,5")
        self.assertEqual(serve.nice_top(43), (60, 20))  # axis 0, 20, 40, 60
        self.assertEqual(serve.nice_top(0), (1, 1))



class FlagsTest(unittest.TestCase):
    """The glow edition: switched on the admin page for everyone, read by the game."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = Path(self.dir.name) / "flags.json"

    def test_off_by_default_and_kept(self):
        flags = serve.Flags(self.path)
        self.assertEqual(flags.get(), {"glow": False})
        self.assertTrue(flags.set("glow", True))
        self.assertFalse(flags.set("nonsense", True))
        self.assertEqual(serve.Flags(self.path).get(), {"glow": True})

    def test_admin_page_shows_the_switch(self):
        page = serve.stats_html({}, 0, 0, flags={"glow": True})
        self.assertIn("Fluo-editie", page)
        self.assertIn("Zet uit", page)
        self.assertIn("Zet aan", serve.stats_html({}, 0, 0, flags={"glow": False}))
        self.assertNotIn("Fluo-editie", serve.stats_html({}, 0, 0))

    def test_only_a_logged_in_admin_can_switch(self):
        import http.client
        import threading as th

        site = Path(self.dir.name) / "site"
        site.mkdir()
        (site / "index.html").write_text("<!doctype html>", encoding="utf-8")
        old = (serve.SITE, serve.FLAGS, serve.ADMIN_PASSWORD)
        serve.SITE, serve.FLAGS, serve.ADMIN_PASSWORD = site, serve.Flags(self.path), "geheim"
        self.addCleanup(lambda: setattr(serve, "SITE", old[0]) or setattr(serve, "FLAGS", old[1]) or setattr(serve, "ADMIN_PASSWORD", old[2]))
        server = serve.Server(("127.0.0.1", 0), serve.Handler)
        th.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        port = server.server_address[1]

        def call(method, path, body="", cookie=""):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            headers = {"Content-Type": "application/x-www-form-urlencoded"}
            if cookie:
                headers["Cookie"] = cookie
            conn.request(method, path, body, headers)
            res = conn.getresponse()
            data = res.read()
            conn.close()
            return res, data

        res, data = call("GET", "/api/flags")
        self.assertEqual(json.loads(data), {"glow": False})
        call("POST", "/admin", "flag=glow&on=1")
        self.assertEqual(serve.FLAGS.get(), {"glow": False})
        res, _ = call("POST", "/admin", "password=geheim")
        cookie = res.getheader("Set-Cookie").split(";")[0]
        res, _ = call("POST", "/admin", "flag=glow&on=1", cookie)
        self.assertEqual(res.status, 303)
        _, data = call("GET", "/api/flags")
        self.assertEqual(json.loads(data), {"glow": True})


class CompressedModelTest(unittest.TestCase):
    """A 3D model goes out compressed to browsers that take it, as it is to the others."""

    def test_model(self):
        import gzip
        import http.client
        from http.server import ThreadingHTTPServer
        from unittest import mock

        with tempfile.TemporaryDirectory() as folder:
            plain = b"glTF" + bytes(5000)
            (Path(folder) / "a.glb").write_bytes(plain)
            (Path(folder) / "a.glb.gz").write_bytes(gzip.compress(plain))
            (Path(folder) / "b.glb").write_bytes(plain)
            with mock.patch.object(serve, "SITE", Path(folder)):
                server = ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
                threading.Thread(target=server.serve_forever, daemon=True).start()
                try:

                    def get(path, method="GET", **headers):
                        conn = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=5)
                        conn.request(method, path, headers={k.replace("_", "-"): v for k, v in headers.items()})
                        res = conn.getresponse()
                        data = res.read()
                        conn.close()
                        return res, data

                    res, data = get("/a.glb?v=1", Accept_Encoding="gzip, br")
                    self.assertEqual((res.status, res.getheader("Content-Encoding"), res.getheader("Content-Type")), (200, "gzip", "model/gltf-binary"))
                    self.assertEqual(gzip.decompress(data), plain)
                    again, data = get("/a.glb", Accept_Encoding="gzip", If_Modified_Since=res.getheader("Last-Modified"))
                    self.assertEqual((again.status, data), (304, b""))
                    head, data = get("/a.glb", "HEAD", Accept_Encoding="gzip")
                    self.assertEqual((head.getheader("Content-Encoding"), data), ("gzip", b""))
                    for path, headers in (("/a.glb", {}), ("/b.glb", {"Accept_Encoding": "gzip"})):
                        res, data = get(path, **headers)
                        self.assertIsNone(res.getheader("Content-Encoding"))
                        self.assertEqual(data, plain)
                    self.assertEqual(get("/none.glb", Accept_Encoding="gzip")[0].status, 404)
                finally:
                    server.shutdown()
                    server.server_close()


class RequestBodyTest(unittest.TestCase):
    """A body that is not read whole must never be taken for the next request."""

    def setUp(self):
        self.server = serve.Server(("127.0.0.1", 0), serve.Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def talk(self, raw: bytes) -> bytes:
        import socket

        out = b""
        with socket.create_connection(self.server.server_address, 5) as s:
            s.sendall(raw)
            s.settimeout(0.5)
            try:
                while chunk := s.recv(65536):
                    out += chunk
            except (TimeoutError, ConnectionError):
                pass
        return out

    def post(self, headers: bytes, body: bytes) -> bytes:
        return self.talk(b"POST /api/event HTTP/1.1\r\nHost: x\r\n" + headers + b"\r\n\r\n" + body)

    NEXT = b"GET /api/flags HTTP/1.1\r\nHost: x\r\n\r\n"

    def test_bodies_that_are_refused(self):
        big = b"x" * serve.MAX_BODY + self.NEXT
        cases = [
            (b"Content-Length: %d" % len(big), big, b"413"),
            (b"Content-Length: abc", self.NEXT, b"400"),
            (b"Content-Length: -5", self.NEXT, b"400"),
            (b"Content-Length: 0\r\nContent-Length: 9", self.NEXT, b"400"),
            (b"Transfer-Encoding: chunked", self.NEXT, b"411"),
        ]
        for headers, body, code in cases:
            with self.subTest(headers=headers):
                out = self.post(headers, body)
                self.assertEqual(out.count(b"HTTP/1.1 "), 1, out)
                self.assertTrue(out.startswith(b"HTTP/1.1 " + code), out)

    def test_get_with_a_body_closes_the_connection(self):
        out = self.talk(b"GET /api/flags HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\n\r\n" % len(self.NEXT) + self.NEXT)
        self.assertEqual(out.count(b"HTTP/1.1 "), 1, out)

    def test_ordinary_requests_share_a_connection(self):
        out = self.post(b"Content-Length: 2", b"{}" + self.NEXT)
        self.assertEqual(out.count(b"HTTP/1.1 "), 2, out)


if __name__ == "__main__":
    unittest.main()
