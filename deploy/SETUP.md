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

It leaves nginx, cloudflared, regenboog, trackwise, misio, automation, and change control as it found them. The Pi does not need Node.js. Each build gives the JavaScript and CSS a new file name, and `index.html` is sent with `Cache-Control: no-cache`, so a new upload is what the browser and Cloudflare fetch.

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

The window opens with the same Pi as Misio (`192.168.1.11`, user `pi`). Enter the SSH password, or choose a key. **Deploy and start** builds the site, uploads it, and installs the service.

Later updates are the same button. It rebuilds, uploads again, and restarts only `hockey`.

The window remembers the last settings in `deploy/deploy_config.json`, including the SSH password. That file is gitignored.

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
