# Gantoise Hockey: notes for Claude

A 3D field hockey game for the browser, live at https://hockey.jbouquet.be, with a test server at https://devhockey.jbouquet.be. It runs on the Raspberry Pi behind a Cloudflare tunnel; how to deploy is in `deploy/SETUP.md`.

## The app is locked in on the Pi

The `hockey` service runs in a read-only sandbox (since 27 December 2026). It may write only to
its `data/` folder (`/home/pi/hockey/data`; the test server `hockey-dev` likewise `/home/pi/hockey-dev/data`). The rest of the disk is read-only for it, and `sudo` doesn't work from inside it.

- Keep new files (data, logs, caches, uploads) under `data/`. A write anywhere else fails with
  `Read-only file system` (`OSError: [Errno 30]` in Python, `EROFS` in Node).
- If a change really needs a new place to write, say so: the path must be added to
  `ReadWritePaths=` in `/etc/systemd/system/hockey.service.d/10-hardening.conf` on the Pi (deploys
  don't touch that file). `sudo app-lockin off hockey` switches the lock-in off as a quick way out.
  Details: "Lock-in on the Pi" in `deploy/SETUP.md`.

The test server is the separate service `hockey-dev`, locked in the same way.

## The Raspberry Pi

The same Pi runs the home heating (Domoticz) and several other sites. Don't change, restart or
upload anything there without the user's go-ahead.
