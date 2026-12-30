# Field hockey on the Raspberry Pi

The match is a static site. Vite builds it on this PC, and the Pi only serves those files. `deploy/serve.py` listens on `127.0.0.1`, and the existing Cloudflare tunnel publishes it.

```
Browser
  └── Cloudflare Tunnel
        └── hockey.jbouquet.be  →  localhost:8766
```

The deployer writes three things:

- the built site in `/home/pi/hockey/site`
- `serve.py` and the systemd unit `/etc/systemd/system/hockey.service`
- the admin password in `/etc/hockey.env` (readable by root only), when one is filled in

It leaves nginx, cloudflared, and any other service on the Pi as it found them. The Pi does not need Node.js. Each build gives the JavaScript and CSS a new file name, and `index.html` is sent with `Cache-Control: no-cache`, so a new upload is what the browser and Cloudflare fetch.

## Multiplayer, statistics and admin

`serve.py` does more than serve files. It uses only the Python standard library, so nothing extra is installed on the Pi.

- **`/ws`** is a WebSocket for the online lobby: names, rooms of two (1 against 1) or up to four (teams of two, or together against the computer), chat, and the messages that set up a direct connection. The match itself goes straight between the browsers (WebRTC). The Pi only passes those set-up messages, and the match messages when a direct connection cannot be made. When it does relay, the player who made the room sends the state about 20 times a second: a few tens of kB/s per other player. Cloudflare tunnels pass WebSockets through without extra settings.
- **Voice** goes directly between the browsers (WebRTC), one connection between each two players. The Pi only passes the set-up messages. Connections go through Google's public STUN server. There is no TURN server, so on some strict networks (some company or school Wi-Fi) voice and the direct match connection may not connect, while the match (through the Pi) and chat still work.
- **`/api/lobby`** says how many named players are waiting online (in the lobby, or in a room that is not full and has not started), with up to three names. Every open page asks every 5 s while it is visible (about 2-3 ms of work each on a Pi 4, and not written to the log), also during a game alone, and shows a small notice in the bottom-left corner when someone is waiting. The asking page leaves itself out. It is a plain request: nobody stays connected for it.
- **`/api/event`** counts what is played: matches, training (and which one), multiplayer, tennis, padel, goals, field or hall, age, difficulty, opponent. The counts are kept as totals since the start, and per day for the last 90 days.
- **Visits** to `/` are counted per day. Unique visitors are counted with a salted hash that changes every day. For each unique visitor, the rough device type, browser, operating system and the hour (on the Pi's clock) are counted from the User-Agent and kept for 90 days. Bots are counted separately. No IP addresses are stored.
- **`/admin`** shows these statistics for the last 7, 30 or 90 days or since the start (`?periode=7|30|90|alles`): headline numbers compared with the period before, visitors and games per day (per week for periods longer than 90 days), the busiest hours and weekdays, what is played, devices, the training leaderboards, and a table with every number per day. Hover over or tap a column for its numbers. The page refreshes itself every minute. Its password comes from the `HOCKEY_ADMIN_PASSWORD` environment variable. There is no default: without it, `/admin` is switched off. After 5 wrong tries in 10 minutes, that address is blocked for a while. A login stays valid for 12 hours.

The statistics are in `/home/pi/hockey/data/stats.json`, the training leaderboard is in `scores.json` next to it, and the admin switches (Fluo edition) are in `flags.json`. They survive an update:

- The deployer replaces only `site/` and `serve.py`. It never touches `data/`.
- Before each restart, the deployer copies the statistics and the leaderboard to `data/backups/` with the date and time in the name, and keeps the newest 20 of each. It also makes sure `data/` belongs to the user the service runs as, so the server can write there. Afterwards the log names the files it kept and their size.
- Changes are written a few seconds after they happen. When the service stops (a deploy, a restart, the Pi shutting down), `serve.py` writes what is still waiting first.
- Each save goes through a temporary file, so a power cut cannot leave half a file behind. If a file still cannot be read at start-up, it is kept as `stats.json.broken-<date-time>` and a new one is started, so the old numbers are never overwritten.

To restore a copy: `sudo systemctl stop hockey`, copy the file from `data/backups/` over `data/stats.json` (or `scores.json`), then `sudo systemctl start hockey`.

To try multiplayer on this PC while developing, run the local server next to the Vite dev server. Vite forwards `/ws`, `/api` and `/admin` to it:

```powershell
npx vite build
$env:HOCKEY_ADMIN_PASSWORD = "choose-a-password"   # only needed to open /admin
python deploy/serve.py --port 8766 --site dist --data deploy/data-local
```

## One-time Cloudflare hostname

The tunnel is managed in the Cloudflare dashboard, so this step is manual. Do it once, after the service is running.

1. Open [https://one.dash.cloudflare.com](https://one.dash.cloudflare.com)
2. **Networks** → **Tunnels**
3. Tunnel `jbouquet` → **⋯** → **Configure**
4. **Public Hostname** → **Add a public hostname**
5. Fill in:
   - **Subdomain:** `hockey`
   - **Domain:** `jbouquet.be`
   - **Path:** empty
   - **Service type:** `HTTP`
   - **URL:** `localhost:8766`
6. **Save hostname**

Cloudflare creates the DNS record. Then open `https://hockey.jbouquet.be`.

## Deploy from this PC

```powershell
py -3 -m venv .venv
.venv/Scripts/python -m pip install -r deploy/requirements.txt
.venv/Scripts/python deploy/deploy_hockey.py
```

The window opens with host `192.168.1.11`, user `pi`. Enter the SSH password, or choose a key. Fill in **Admin password** (any length, any characters) to turn on `/admin`. It is stored base64-encoded in `/etc/hockey.env`, so spaces, quotes and `$` are fine. **Deploy and start** builds the site, uploads it, and installs the service.

Later updates are the same button. It rebuilds, uploads again, and restarts only `hockey`. If **Admin password** is empty, the password already on the Pi is kept; if there is none, the log says that `/admin` is off. To set or change only the admin password, fill it in and press **Restart service**: that skips the build and upload.

Then open `https://hockey.jbouquet.be/admin` and log in with that password.

## Test server (devhockey.jbouquet.be)

At the top of the window, **Target** picks where a deploy goes:

| | Live | Test |
|---|---|---|
| Public name | `hockey.jbouquet.be` | `devhockey.jbouquet.be` |
| Service | `hockey` | `hockey-dev` |
| Port on the Pi | `8766` | `8768` |
| Folder | `/home/pi/hockey` | `/home/pi/hockey-dev` |
| Admin password | `/etc/hockey.env` | `/etc/hockey-dev.env` |

Each target keeps its own folder, port, admin password and data (statistics, leaderboard), so a test deploy never touches the live site. The window refuses to give both targets the same folder or port, and it watches the live service during a test deploy (and the other way round). The site is built from the branch checked out on this PC; the window shows it. To try a branch such as `realistic`, check it out, pick **Test**, and press **Deploy and start**. Deploying a branch other than `main` to **Live** asks for confirmation first.

The test hostname is added once in Cloudflare, the same way as the live one (see above), with **Subdomain** `devhockey` and **URL** `localhost:8768`.

The window remembers the last settings in `deploy/deploy_config.json` (gitignored). The SSH and admin passwords are not in it: they are kept in the Windows Credential Manager under `gantoise-hockey-deploy` (passwords an older version left in the file move there by themselves). After an update of the script, run the `pip install` line above once more.

The window only connects to a computer whose SSH key is known, in `~/.ssh/known_hosts` or agreed to in the window (kept in `%LOCALAPPDATA%\gantoise-hockey\known_hosts`). If the Pi is installed anew its key changes: remove the old line there first.

## What gets uploaded

The contents of `dist/` (the production build) and `deploy/serve.py`. Source, `node_modules`, and `launcher.py` stay on this PC. Files in `site/` that are no longer in the build are removed.

The build also makes a compressed copy of each 3D model (`.glb.gz`), which `serve.py` sends to browsers that accept it, and `version.json` with the build number: a browser in the lobby that still runs an older build is told to reload.

## Checks the script runs

Before it restarts anything, it records whether cloudflared, nginx, and any other services named in `deploy/deploy_config.json` are up, and checks their ports. After the restart it records them again. If one of those drops, the log says so. That config file stays on this PC and is not committed.

On the Pi, the game itself is checked with a request to `http://127.0.0.1:8766/`.

## What is logged

`serve.py` writes to the systemd journal, which is on the SD card. Only what is worth reading later goes there: the start and stop of the service, tries to log in to `/admin` (wrong or right, with the time), requests the server failed on (5xx), and trouble reading or saving the statistics. Pages, files, game events, scores, the lobby check, WebSockets, 404s from bots and browsers that hang up halfway are not logged. On top of that, the service may write at most 100 lines per 30 seconds (`LogRateLimitBurst` in the unit), in case something ever goes wrong in a loop.

The files in `data/` stay small: the statistics add a few numbers a day, a leaderboard keeps at most 100 names per training, and `data/backups/` keeps the newest 20 copies of each file.

The journal as a whole (all services on the Pi) is limited by journald itself, by default to 10% of the disk. To make it smaller for the whole Pi, for example 100 MB:

```bash
sudo mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=100M\n' | sudo tee /etc/systemd/journald.conf.d/size.conf
sudo systemctl restart systemd-journald
```

## Useful commands on the Pi

```bash
systemctl status hockey
journalctl -u hockey -n 50 --no-pager
journalctl --disk-usage          # how much the whole journal takes
df -h /                          # free space on the SD card
curl -I http://127.0.0.1:8766/
systemctl status cloudflared
```

## Lock-in on the Pi (read-only sandbox)

Since 27 December 2026 the `hockey` service, and the test server `hockey-dev`, each runs locked in. A systemd drop-in,
`/etc/systemd/system/hockey.service.d/10-hardening.conf`, makes the whole disk read-only for the
app except its `data/` folder (`/home/pi/hockey/data`, `/home/pi/hockey-dev/data`), gives it a private `/tmp`, and blocks `sudo` and every other way to gain rights
(`NoNewPrivileges`). Deploys don't touch this file, so it stays in place across updates.

**When a new version writes somewhere new** (a new data folder, a log file, a cache outside the
paths above), that write fails with `Read-only file system` (in Python: `OSError: [Errno 30] Read-only file system`). Then:

1. Right away: `sudo app-lockin off hockey` switches the lock-in off and restarts the app.
   `sudo app-lockin status` shows all apps; `on` switches it back.
2. Add the new path to `ReadWritePaths=` in `10-hardening.conf` (paths separated by spaces; put
   `-` in front of a path that may not exist yet), then `sudo systemctl daemon-reload` and
   `sudo app-lockin on hockey`.

Easiest is to keep new files under the writable folder above, so nothing needs to change.

For the test server use `hockey-dev` in the commands above (its drop-in is `/etc/systemd/system/hockey-dev.service.d/10-hardening.conf`).
