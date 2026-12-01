# Field hockey on the Raspberry Pi

The match is a static site. Vite builds it on this PC, and the Pi only serves those files. `deploy/serve.py` listens on `127.0.0.1`, and the existing Cloudflare tunnel publishes it.

```
Browser
  └── Cloudflare Tunnel (jbouquet)
        ├── regenboog.jbouquet.be   →  localhost:3000
        ├── trackwise.jbouquet.be   →  localhost:8000
        ├── misio.jbouquet.be       →  localhost:8765
        ├── automation.jbouquet.be  →  localhost:8800
        ├── change.jbouquet.be      →  localhost:8810
        └── hockey.jbouquet.be      →  localhost:8766
```

The deployer writes two things:

- the built site in `/home/pi/hockey/site`
- `serve.py` and the systemd unit `/etc/systemd/system/hockey.service`
- the admin password in `/etc/hockey.env` (readable by root only), when one is filled in

It leaves nginx, cloudflared, regenboog, trackwise, misio, automation, and change control as it found them. The Pi does not need Node.js. Each build gives the JavaScript and CSS a new file name, and `index.html` is sent with `Cache-Control: no-cache`, so a new upload is what the browser and Cloudflare fetch.

## Multiplayer, statistics and admin

`serve.py` does more than serve files. It uses only the Python standard library, so nothing extra is installed on the Pi.

- **`/ws`** is a WebSocket for the online lobby: names, rooms of two (1 against 1) or up to four (teams of two, or together against the computer), chat, and passing messages between the players of a room. The player who made the room runs the match in their browser and sends the state about 20 times a second; the Pi passes it on to each other player. That is a few tens of kB/s per other player through the Pi. Cloudflare tunnels pass WebSockets through without extra settings.
- **Voice** goes directly between the browsers (WebRTC), one connection between each two players. The Pi only passes the set-up messages. Connections go through Google's public STUN server. There is no TURN server, so on some strict networks (some company or school Wi-Fi) voice may not connect, while the match and chat still work.
- **`/api/event`** counts what is played: matches, training, multiplayer, goals, field or hall, difficulty, opponent.
- **Visits** to `/` are counted per day. Unique visitors are counted with a salted hash that changes every day. For each unique visitor, the rough device type, browser and operating system are counted from the User-Agent and kept for 90 days. Bots are counted separately. No IP addresses are stored.
- **`/admin`** shows these statistics. Its password comes from the `HOCKEY_ADMIN_PASSWORD` environment variable. There is no default: without it, `/admin` is switched off. After 5 wrong tries in 10 minutes, that address is blocked for a while. A login stays valid for 12 hours.

The statistics are in `/home/pi/hockey/data/stats.json`. The deployer replaces only `site/` and `serve.py`, so the statistics survive an update.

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

The window opens with the same Pi as Misio (`192.168.1.11`, user `pi`). Enter the SSH password, or choose a key. Fill in **Admin password** (at least 8 characters, no spaces, quotes, `\`, `$` or `` ` ``) to turn on `/admin`. **Deploy and start** builds the site, uploads it, and installs the service.

Later updates are the same button. It rebuilds, uploads again, and restarts only `hockey`. If **Admin password** is empty, the password already on the Pi is kept; if there is none, the log says that `/admin` is off.

The window remembers the last settings in `deploy/deploy_config.json`, including the SSH and admin passwords. That file is gitignored.

## What gets uploaded

The contents of `dist/` (the production build) and `deploy/serve.py`. Source, `node_modules`, and `launcher.py` stay on this PC.

## Checks the script runs

Before it restarts anything, it records whether cloudflared, trackwise, nginx, misio, automation, change control, and their ports are up. After the restart it records them again. If one of those drops, the log says so.

On the Pi, the game itself is checked with a request to `http://127.0.0.1:8766/`.

## Useful commands on the Pi

```bash
systemctl status hockey
journalctl -u hockey -n 50 --no-pager
curl -I http://127.0.0.1:8766/
systemctl status cloudflared
```