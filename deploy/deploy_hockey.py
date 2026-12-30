#!/usr/bin/env python3
"""Deploy the field hockey game to the Raspberry Pi over SSH.

The match is built on this PC (Vite). The Pi only serves the files,
on 127.0.0.1:8766 via systemd.

Two targets: Live (hockey.jbouquet.be, service "hockey") and Test
(devhockey.jbouquet.be, service "hockey-dev" on 127.0.0.1:8768). Each has
its own folder, port, admin password and data, so a test deploy (for
example of the "realistic" branch) never touches the live site.

The Cloudflare public hostname is added once in the dashboard.
This script does not edit nginx or cloudflared, and it does not
restart other services. Ports and service names already in use on the
Pi are read from deploy/deploy_config.json, which is not committed.

Usage:
  .venv/Scripts/python deploy/deploy_hockey.py
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import queue
import re
import shlex
import shutil
import stat
import subprocess
import sys
import threading
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, messagebox, scrolledtext, ttk

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
CONFIG_FILE = SCRIPT_DIR / "deploy_config.json"
DIST = PROJECT_ROOT / "dist"
# Keys of computers agreed to in this window (outside the synced project folder).
KNOWN_HOSTS = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share") / "gantoise-hockey" / "known_hosts"

# Ports this game must not take. Further ports and service names live in
# deploy/deploy_config.json (gitignored): reserved_ports, neighbor_ports,
# neighbor_units, blocked_folders.
BASE_RESERVED_PORTS = {
    22: "SSH",
    53: "DNS",
    80: "nginx",
    443: "nginx",
}
BASE_NEIGHBOR_PORTS = {
    80: "nginx",
    443: "nginx",
}
BASE_NEIGHBOR_UNITS = ("cloudflared", "nginx")

DEFAULT_HOST = "192.168.1.11"

# Where a deploy goes. "env_file" holds the /admin password on the Pi (only root can read it;
# systemd passes it to serve.py).
TARGETS = {
    "live": {
        "label": "Live",
        "service": "hockey",
        "port": 8766,
        "domain": "hockey.jbouquet.be",
        "remote_dir": "/home/pi/hockey",
        "env_file": "/etc/hockey.env",
    },
    "test": {
        "label": "Test",
        "service": "hockey-dev",
        "port": 8768,  # (8767 is taken by another program on the Pi)
        "domain": "devhockey.jbouquet.be",
        "remote_dir": "/home/pi/hockey-dev",
        "env_file": "/etc/hockey-dev.env",
    },
}
TARGET_FIELDS = ("remote_dir", "app_port", "domain", "admin_password")

try:
    import keyring
    import keyring.errors
    import paramiko
except ImportError:
    print("paramiko or keyring is not installed.")
    print("From the Hockey folder:")
    print("  py -3 -m venv .venv")
    print("  .venv/Scripts/python -m pip install -r deploy/requirements.txt")
    print("  .venv/Scripts/python deploy/deploy_hockey.py")
    sys.exit(1)


# The passwords (SSH, and /admin of each target) are not in deploy_config.json: this folder is synced to
# OneDrive. They are in the password store of this PC's user (Windows Credential Manager).
KEYRING_SERVICE = "gantoise-hockey-deploy"


def _secrets(data):
    """Every password field of the config: (its name in the password store, the dict it sits in, its key)."""
    yield "ssh", data, "password"
    yield "admin-live", data, "admin_password"  # (older configs: the live target at the top level)
    targets = data.get("targets")
    for key, target in (targets.items() if isinstance(targets, dict) else ()):
        if isinstance(target, dict):
            yield f"admin-{key}", target, "admin_password"


def _read_file():
    try:
        if CONFIG_FILE.is_file():
            data = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
    except (ValueError, OSError):
        pass
    return {}


def _write_file(data):
    """Through a temporary file: a crash halfway must not cost the settings."""
    tmp = CONFIG_FILE.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        os.replace(tmp, CONFIG_FILE)
    except OSError as exc:
        print(f"The deploy settings could not be saved: {exc}")


def _store_password(name, value):
    """Keep a password ("" removes it). True only once it reads back the same."""
    try:
        if (keyring.get_password(KEYRING_SERVICE, name) or "") != value:
            if value:
                keyring.set_password(KEYRING_SERVICE, name, value)
            else:
                keyring.delete_password(KEYRING_SERVICE, name)
        return (keyring.get_password(KEYRING_SERVICE, name) or "") == value
    except keyring.errors.KeyringError as exc:
        print(f"The password store of this PC did not work ({exc}).")
        return False


def _stored_password(name):
    try:
        return keyring.get_password(KEYRING_SERVICE, name) or ""
    except keyring.errors.KeyringError:
        return ""


def load_config():
    """The settings with their passwords. Passwords an older version left in the file move to the
    password store first; one that can't be stored stays where it was rather than getting lost."""
    data = _read_file()
    moved = False
    for name, holder, key in list(_secrets(data)):
        if key not in holder:
            continue
        if not holder[key] or _store_password(name, holder[key]):
            del holder[key]
            moved = True
    if moved:
        _write_file(data)
    if "password" not in data:
        data["password"] = _stored_password("ssh")
    targets = data.setdefault("targets", {})
    for key in TARGETS:
        target = targets.setdefault(key, {})
        if "admin_password" not in target:
            target["admin_password"] = _stored_password(f"admin-{key}")
    return data


def save_config(data):
    """The passwords go to the password store, the rest to the file. A password that can't be stored
    is not kept at all (never in the file): it is asked again next time."""
    data = json.loads(json.dumps(data))
    for name, holder, key in list(_secrets(data)):
        if key in holder:
            _store_password(name, holder.pop(key) or "")
    _write_file(data)


def _port_map(raw):
    out = {}
    if not isinstance(raw, dict):
        return out
    for port, owner in raw.items():
        try:
            number = int(port)
        except (TypeError, ValueError):
            continue
        out[number] = str(owner)
    return out


def neighbor_config(cfg=None):
    """Ports and units already used on the Pi. Extra names come from the local config."""
    data = load_config() if cfg is None else cfg
    reserved = dict(BASE_RESERVED_PORTS)
    reserved.update(_port_map(data.get("reserved_ports")))
    neighbors = dict(BASE_NEIGHBOR_PORTS)
    neighbors.update(_port_map(data.get("neighbor_ports")))
    units = data.get("neighbor_units")
    if isinstance(units, list) and units:
        unit_names = tuple(str(name) for name in units)
    else:
        unit_names = BASE_NEIGHBOR_UNITS
    blocked = data.get("blocked_folders")
    if isinstance(blocked, list):
        blocked_names = tuple(str(name).lower() for name in blocked)
    else:
        blocked_names = ()
    return reserved, neighbors, unit_names, blocked_names


# (Only read here: importing this file, as the tests do, must not move any passwords.)
RESERVED_PORTS, NEIGHBOR_PORTS, NEIGHBOR_UNITS, BLOCKED_FOLDERS = neighbor_config(_read_file())


def validate_remote_dir(remote_dir, username):
    path = remote_dir.strip().rstrip("/")
    if not path.startswith("/"):
        raise ValueError("Remote folder must be an absolute path, such as /home/pi/hockey.")
    if re.search(r"[\s'\"$`\\]", path):
        raise ValueError("Remote folder cannot contain spaces or quotes.")
    home = f"/home/{username}"
    if path == home or not path.startswith(home + "/"):
        raise ValueError(
            f"Remote folder must be a new directory inside {home}, such as {home}/hockey."
        )
    lowered = path.lower()
    for name in BLOCKED_FOLDERS:
        if name in lowered:
            raise ValueError(
                f"Remote folder looks like the {name} site. Pick a separate folder, such as {home}/hockey."
            )
    leaf = path.rsplit("/", 1)[-1]
    if leaf in {".", ".."} or leaf.startswith("."):
        raise ValueError("Choose a normal folder name, such as hockey.")
    return path


def validate_port(port):
    if port < 1024 or port > 65535:
        raise ValueError("App port must be between 1024 and 65535.")
    owner = RESERVED_PORTS.get(port)
    if owner:
        raise ValueError(f"Port {port} belongs to {owner}. Hockey uses {TARGETS['live']['port']} (test {TARGETS['test']['port']}).")
    return port


def target_settings(cfg, key):
    """The folder, port, public name and admin password of one target, from the local config.

    Older configs kept the live target's fields at the top level; those still count for Live.
    """
    t = TARGETS[key]
    saved = (cfg.get("targets") or {}).get(key) or {}
    legacy = cfg if key == "live" else {}
    def pick(name, default):
        value = saved.get(name, legacy.get(name))
        return default if value in (None, "") else value
    return {
        "remote_dir": pick("remote_dir", t["remote_dir"]),
        "app_port": str(pick("app_port", t["port"])),
        "domain": pick("domain", t["domain"]),
        "admin_password": saved.get("admin_password", legacy.get("admin_password", "")) or "",
    }


def check_targets_apart(key, remote_dir, port, cfg):
    """Test and live never share a folder or a port: a test deploy must not overwrite the live site."""
    other = "test" if key == "live" else "live"
    theirs = target_settings(cfg, other)
    if remote_dir.rstrip("/") == str(theirs["remote_dir"]).rstrip("/"):
        raise ValueError(f"{TARGETS[key]['label']} and {TARGETS[other]['label']} cannot use the same folder ({remote_dir}).")
    if str(port) == str(theirs["app_port"]):
        raise ValueError(f"{TARGETS[key]['label']} and {TARGETS[other]['label']} cannot use the same port ({port}).")


def current_branch():
    """The git branch being deployed ("" when git is not available)."""
    try:
        out = subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=PROJECT_ROOT, capture_output=True, text=True, timeout=10)
        return out.stdout.strip() if out.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def find_node():
    found = shutil.which("node")
    if found:
        return found
    for candidate in (
        Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "nodejs" / "node.exe",
        Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "nodejs" / "node.exe",
        Path.home() / "AppData" / "Roaming" / "nvm" / "current" / "node.exe",
        Path("/usr/local/bin/node"),
        Path("/opt/homebrew/bin/node"),
    ):
        if candidate.is_file():
            return str(candidate)
    return None


def find_npm(node):
    cli = Path(node).parent / "node_modules" / "npm" / "bin" / "npm-cli.js"
    if cli.is_file():
        return [node, str(cli)]
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm") or shutil.which("npm")
    return [npm] if npm else None


def run_local(args, log, cwd, env=None):
    log("$ " + " ".join(args))
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    proc = subprocess.Popen(
        args,
        cwd=cwd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        creationflags=flags,
    )
    assert proc.stdout is not None
    for raw in proc.stdout:
        line = raw.rstrip()
        if line:
            log(line)
    code = proc.wait()
    if code != 0:
        raise RuntimeError(f"Command failed (exit {code}): {' '.join(args)}")


def build_site(log):
    node = find_node()
    if not node:
        raise RuntimeError("Node.js was not found. Install it from https://nodejs.org and try again.")
    npm = find_npm(node)
    if not npm:
        raise RuntimeError("npm was not found next to Node.js.")
    # npm runs tsc and vite by name. Those commands call "node", so the Node
    # folder has to be on PATH even when this window was started without it.
    env = os.environ.copy()
    node_dir = str(Path(node).parent)
    env["PATH"] = node_dir + os.pathsep + env.get("PATH", "")
    if not (PROJECT_ROOT / "node_modules" / "vite").exists():
        log("Installing npm dependencies...")
        run_local([*npm, "install"], log, PROJECT_ROOT, env)
    log("Building the production site...")
    run_local([*npm, "run", "build"], log, PROJECT_ROOT, env)
    if not (DIST / "index.html").is_file():
        raise RuntimeError("The build finished without dist/index.html.")


def validate_admin_password(password):
    """An empty password keeps whatever is set on the Pi. Any other password is fine: it is written
    base64-encoded (see admin_env_line), so no character can clash with the env file."""
    if "\n" in password or "\r" in password:
        raise ValueError("The admin password cannot contain a line break.")
    return password


def admin_env_line(password):
    """The line for /etc/hockey.env. Base64 holds only letters, digits, + / and =, so spaces, quotes,
    $ and backslashes in the password reach serve.py unchanged (systemd reads those specially)."""
    encoded = base64.b64encode(password.encode("utf-8")).decode("ascii")
    return f"HOCKEY_ADMIN_PASSWORD_B64={encoded}"


def service_unit(user, remote_dir, port, python_bin, target):
    return f"""[Unit]
Description=Field hockey game ({target["label"].lower()})
After=network.target

[Service]
Type=simple
User={user}
WorkingDirectory={remote_dir}
ExecStart={python_bin} {remote_dir}/serve.py --host 127.0.0.1 --port {port}
Restart=always
RestartSec=3
Environment=PYTHONUNBUFFERED=1
EnvironmentFile=-{target["env_file"]}
MemoryMax=64M
# A safety net for the SD card: should the server ever spill messages (an error in a loop),
# journald keeps at most 100 lines per 30 s of this service and says how many it dropped.
LogRateLimitIntervalSec=30s
LogRateLimitBurst=100

[Install]
WantedBy=multi-user.target
"""


class AskHostKey(paramiko.MissingHostKeyPolicy):
    """A computer whose key is not known yet: `confirm(host, fingerprint)` decides, else no connection."""

    def __init__(self, confirm):
        self.confirm = confirm

    def missing_host_key(self, client, hostname, key):
        digest = base64.b64encode(hashlib.sha256(key.asbytes()).digest()).decode("ascii").rstrip("=")
        fingerprint = f"{key.get_name()} SHA256:{digest}"
        if not (self.confirm and self.confirm(hostname, fingerprint)):
            raise paramiko.SSHException(f"The key of {hostname} is not known ({fingerprint}): not connected.")
        client.get_host_keys().add(hostname, key.get_name(), key)
        client.save_host_keys(str(KNOWN_HOSTS))


class SSH:
    def __init__(self, host, port, username, password, key_filename, confirm_host=None):
        self.host = host
        self.port = port
        self.username = username
        self.password = password or None
        self.key_filename = key_filename if key_filename and os.path.isfile(key_filename) else None
        self.client = None
        self.sudo_mode = None  # "nopasswd" or "password"
        self.confirm_host = confirm_host

    def connect(self):
        client = paramiko.SSHClient()
        # The Pi must show the key this PC knows (~/.ssh/known_hosts), or one that was agreed to here:
        # the password is not given to a computer that only claims to be the Pi.
        client.load_system_host_keys()
        try:
            KNOWN_HOSTS.parent.mkdir(parents=True, exist_ok=True)
            KNOWN_HOSTS.touch(exist_ok=True)
            client.load_host_keys(str(KNOWN_HOSTS))
        except OSError as exc:
            print(f"The list of known computers could not be read: {exc}")
        client.set_missing_host_key_policy(AskHostKey(self.confirm_host))
        kwargs = {
            "hostname": self.host,
            "port": self.port,
            "username": self.username,
            "timeout": 15,
            "allow_agent": True,
            "look_for_keys": self.key_filename is None,
        }
        if self.key_filename:
            kwargs["key_filename"] = self.key_filename
            kwargs["look_for_keys"] = False
        if self.password:
            kwargs["password"] = self.password
        client.connect(**kwargs)
        self.client = client

    def close(self):
        if self.client:
            self.client.close()
            self.client = None

    def run(self, command, timeout=60):
        stdin, stdout, stderr = self.client.exec_command(command, timeout=timeout)
        out = stdout.read().decode("utf-8", errors="replace")
        err = stderr.read().decode("utf-8", errors="replace")
        code = stdout.channel.recv_exit_status()
        return code, out, err

    def ensure_sudo(self):
        if self.sudo_mode:
            return
        code, _, _ = self.run("sudo -n true")
        if code == 0:
            self.sudo_mode = "nopasswd"
            return
        if not self.password:
            raise RuntimeError(
                "The Pi user cannot run sudo without a password, and no SSH password was given."
            )
        self.sudo_mode = "password"
        code, out, err = self._sudo_bash("true")
        if code != 0:
            self.sudo_mode = None
            detail = (err or out).strip()
            raise RuntimeError(f"sudo failed on the Pi. {detail}")

    def sudo_bash(self, script, timeout=90):
        self.ensure_sudo()
        return self._sudo_bash(script, timeout=timeout)

    def _sudo_bash(self, script, timeout=90):
        # sudo -S reads the password from stdin, then passes the rest to bash.
        # With NOPASSWD, sudo -n must be used so the script is not eaten as a password.
        if self.sudo_mode == "password":
            remote = "sudo -S -p '' bash -s"
        else:
            remote = "sudo -n bash -s"
        stdin, stdout, stderr = self.client.exec_command(remote, timeout=timeout)
        if self.sudo_mode == "password":
            stdin.write(self.password + "\n")
        stdin.write(script)
        if not script.endswith("\n"):
            stdin.write("\n")
        stdin.channel.shutdown_write()
        out = stdout.read().decode("utf-8", errors="replace")
        err = stderr.read().decode("utf-8", errors="replace")
        code = stdout.channel.recv_exit_status()
        if self.password:
            err = err.replace(self.password, "*****")
            out = out.replace(self.password, "*****")
        return code, out, err


def _mkdirs(sftp, remote_dir):
    parts = remote_dir.strip("/").split("/")
    for i in range(1, len(parts) + 1):
        current = "/" + "/".join(parts[:i])
        try:
            sftp.stat(current)
        except FileNotFoundError:
            sftp.mkdir(current)


def _remote_files(sftp, folder):
    found = []
    try:
        entries = sftp.listdir_attr(folder)
    except FileNotFoundError:
        return found
    for entry in entries:
        remote = f"{folder}/{entry.filename}"
        if stat.S_ISDIR(entry.st_mode):
            found.extend(_remote_files(sftp, remote))
        else:
            found.append(remote)
    return found


def upload_site(ssh, remote_dir, log):
    local_files = [path for path in DIST.rglob("*") if path.is_file()]
    if not local_files:
        raise RuntimeError("dist/ is empty. Build the site before uploading.")
    site_root = f"{remote_dir}/site"
    sftp = ssh.client.open_sftp()
    kept = set()
    try:
        _mkdirs(sftp, site_root)
        for path in local_files:
            rel = path.relative_to(DIST).as_posix()
            remote = f"{site_root}/{rel}"
            _mkdirs(sftp, remote.rsplit("/", 1)[0])
            log(f"  upload site/{rel}")
            sftp.put(str(path), remote)
            kept.add(remote)
        for stale in _remote_files(sftp, site_root):
            if stale not in kept:
                log(f"  remove {stale.removeprefix(remote_dir + '/')}")
                sftp.remove(stale)
        log("  upload serve.py")
        sftp.put(str(SCRIPT_DIR / "serve.py"), f"{remote_dir}/serve.py")
    finally:
        sftp.close()


def parse_snapshot(text):
    units = {}
    ports = set()
    section = None
    for raw in text.splitlines():
        line = raw.strip()
        if line == "PORTS":
            section = "ports"
            continue
        if line == "UNITS":
            section = "units"
            continue
        if not line or section is None:
            continue
        if section == "ports":
            # ss local address is the 4th field: 0.0.0.0:8766 or [::]:22
            fields = line.split()
            if len(fields) < 4:
                continue
            addr = fields[3]
            port_text = addr.rsplit(":", 1)[-1]
            if port_text.isdigit():
                ports.add(int(port_text))
        elif section == "units":
            name, _, state = line.partition(" ")
            units[name] = state.strip() or "unknown"
    return units, ports


def watched_units(target):
    """The neighbours, the other hockey target (a test deploy must not break live), and this one."""
    others = tuple(t["service"] for t in TARGETS.values() if t["service"] != target["service"])
    return (*NEIGHBOR_UNITS, *others), target["service"]


def snapshot_script(target):
    neighbours, own = watched_units(target)
    names = " ".join(shlex.quote(name) for name in (*neighbours, own))
    return f"""
echo PORTS
ss -ltnH || true
echo UNITS
for s in {names}; do
  st=$(systemctl is-active "$s" 2>/dev/null || true)
  echo "$s ${{st:-unknown}}"
done
"""


def snapshot(ssh, target):
    code, out, err = ssh.run(snapshot_script(target))
    if code != 0 and not out.strip():
        raise RuntimeError(f"Could not read service status from the Pi. {err.strip()}")
    return parse_snapshot(out)


def format_snapshot(units, ports, target):
    lines = []
    neighbours, own = watched_units(target)
    for name in (*neighbours, own):
        lines.append(f"  {name}: {units.get(name, 'unknown')}")
    for port, owner in NEIGHBOR_PORTS.items():
        mark = "listening" if port in ports else "down"
        lines.append(f"  port {port} ({owner}): {mark}")
    return "\n".join(lines)


def neighbour_regressions(before, after, target):
    before_units, before_ports = before
    after_units, after_ports = after
    problems = []
    for name in watched_units(target)[0]:
        if before_units.get(name) == "active" and after_units.get(name) != "active":
            problems.append(f"{name} was active and is now {after_units.get(name, 'unknown')}")
    for port, owner in NEIGHBOR_PORTS.items():
        if port in before_ports and port not in after_ports:
            problems.append(f"port {port} ({owner}) stopped listening")
    return problems


def install_service(ssh, remote_dir, port, admin_password, log, target):
    service = target["service"]
    env_file = target["env_file"]
    code, out, err = ssh.run("command -v python3")
    python_bin = out.strip().splitlines()[0].strip() if out.strip() else ""
    if code != 0 or not python_bin.startswith("/"):
        raise RuntimeError("python3 was not found on the Pi.")
    code, out, err = ssh.run(
        f"{shlex.quote(python_bin)} -c \"import sys; raise SystemExit(0 if sys.version_info >= (3, 7) else 1)\""
    )
    if code != 0:
        raise RuntimeError("The Pi needs Python 3.7 or newer to run serve.py.")

    code, out, err = ssh.run("command -v ss")
    if code != 0:
        raise RuntimeError("ss is not installed on the Pi, so the port check cannot run.")

    unit = service_unit(ssh.username, remote_dir, port, python_bin, target)
    checker = (
        "import urllib.request, sys\n"
        f"data = urllib.request.urlopen('http://127.0.0.1:{port}/', timeout=2).read(12000)\n"
        "sys.exit(0 if b'id=\"app\"' in data else 1)\n"
    )
    sftp = ssh.client.open_sftp()
    try:
        with sftp.file(f"/tmp/{service}.service", "wb") as handle:
            handle.write(unit.encode("utf-8"))
        with sftp.file(f"/tmp/{service}-check.py", "wb") as handle:
            handle.write(checker.encode("utf-8"))
    finally:
        sftp.close()

    # The script reaches bash over stdin, so the password is never on a command line.
    if admin_password:
        admin_env = f"""(umask 077; printf '%s\\n' {shlex.quote(admin_env_line(admin_password))} > {env_file}.new)
chown root:root {env_file}.new
mv -f {env_file}.new {env_file}
echo "ADMIN_PASSWORD_SET"
"""
    else:
        admin_env = f"""if [ -s {env_file} ]; then echo "ADMIN_PASSWORD_KEPT"; else echo "ADMIN_PASSWORD_MISSING"; fi
"""

    # The statistics and the leaderboard live in data/ next to site/. The upload only replaces
    # site/ and serve.py, so data/ stays; on top of that every deploy keeps a dated copy of both
    # files in data/backups/ (the newest 20 of each), and makes sure the service may write there.
    data_dir = shlex.quote(f"{remote_dir}/data")
    owner = shlex.quote(ssh.username)
    keep_data = f"""DATA={data_dir}
install -d -o {owner} -g "$(id -gn {owner})" "$DATA"
stamp=$(date +%Y%m%d-%H%M%S)
for f in stats scores; do
  if [ -s "$DATA/$f.json" ]; then
    install -d -o {owner} -g "$(id -gn {owner})" "$DATA/backups"
    cp -p "$DATA/$f.json" "$DATA/backups/$f-$stamp.json"
    ls -1t "$DATA/backups/$f-"*.json | tail -n +21 | xargs -r rm -f
  fi
done
chown -R {owner}:"$(id -gn {owner})" "$DATA"
"""
    report_data = """for f in stats scores; do
  if [ -s "$DATA/$f.json" ]; then echo "DATA_KEPT $f.json $(stat -c %s "$DATA/$f.json") bytes"; else echo "DATA_NONE $f.json"; fi
done
echo "DATA_BACKUPS $(ls -1 "$DATA/backups" 2>/dev/null | wc -l)"
"""

    script = f"""
set -eu
PORT={port}
if ss -ltnH "sport = :$PORT" | grep -q .; then
  state=$(systemctl is-active {service} 2>/dev/null || true)
  if [ "$state" != "active" ]; then
    echo "PORT_BUSY"
    ss -ltnH "sport = :$PORT" || true
    exit 3
  fi
fi
{keep_data}{admin_env}install -m 644 /tmp/{service}.service /etc/systemd/system/{service}.service
rm -f /tmp/{service}.service
systemctl daemon-reload
systemctl enable {service}
systemctl restart {service}
ok=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if {shlex.quote(python_bin)} /tmp/{service}-check.py; then
    ok=1
    break
  fi
  sleep 0.4
done
rm -f /tmp/{service}-check.py
if [ "$ok" != "1" ]; then
  echo "SERVICE_FAILED"
  systemctl status {service} --no-pager || true
  journalctl -u {service} -n 40 --no-pager || true
  exit 4
fi
echo "SERVICE_OK"
{report_data}"""
    log(f"Installing the {service} service (other units are left running)...")
    code, out, err = ssh.sudo_bash(script, timeout=90)
    if out.strip():
        log(out.rstrip())
    if "ADMIN_PASSWORD_MISSING" in out:
        log("No admin password is set on the Pi, so /admin is switched off. Fill in 'Admin password' and deploy again to turn it on.")
    elif "ADMIN_PASSWORD_KEPT" in out:
        log("The admin password already on the Pi is kept (the field was left empty).")
    kept = [line.split(" ", 1)[1] for line in out.splitlines() if line.startswith("DATA_KEPT ")]
    if kept:
        log(f"Statistics and leaderboard kept: {', '.join(kept)}. A dated copy of each is in {remote_dir}/data/backups.")
    if code != 0:
        detail = (err or out).strip()
        if "PORT_BUSY" in out:
            raise RuntimeError(
                f"Port {port} is already taken by something other than the {service} service.\n{detail}"
            )
        raise RuntimeError(f"Could not start the {service} service.\n{detail}")


def cloudflare_steps(domain, port):
    subdomain, _, zone = domain.partition(".")
    if not zone:
        subdomain, zone = "hockey", "jbouquet.be"
    return f"""Add this public hostname once, on the existing tunnel:

  https://one.dash.cloudflare.com
  Networks -> Tunnels -> jbouquet -> Configure -> Public Hostname
  Subdomain: {subdomain}
  Domain:    {zone}
  Type:      HTTP
  URL:       localhost:{port}

Cloudflare creates the DNS record. Then open https://{domain}
"""


class DeployApp:
    def __init__(self):
        self.win = tk.Tk()
        self.win.title("Field hockey – deploy to Raspberry Pi")
        self.win.geometry("760x720")
        self.win.minsize(640, 560)
        self._busy = False
        self._save_timer = None

        cfg = load_config()
        root = ttk.Frame(self.win, padding=10)
        root.pack(fill=tk.BOTH, expand=True)

        ssh_frame = ttk.LabelFrame(root, text="SSH", padding=8)
        ssh_frame.grid(row=0, column=0, sticky=tk.EW)
        ssh_frame.columnconfigure(1, weight=1)

        ttk.Label(ssh_frame, text="Host").grid(row=0, column=0, sticky=tk.W, pady=2)
        self.host = ttk.Entry(ssh_frame)
        self.host.insert(0, cfg.get("host", DEFAULT_HOST))
        self.host.grid(row=0, column=1, sticky=tk.EW, padx=(8, 0), pady=2)

        ttk.Label(ssh_frame, text="SSH port").grid(row=1, column=0, sticky=tk.W, pady=2)
        self.ssh_port = ttk.Entry(ssh_frame, width=8)
        self.ssh_port.insert(0, str(cfg.get("ssh_port", "22")))
        self.ssh_port.grid(row=1, column=1, sticky=tk.W, padx=(8, 0), pady=2)

        ttk.Label(ssh_frame, text="User").grid(row=2, column=0, sticky=tk.W, pady=2)
        self.username = ttk.Entry(ssh_frame, width=24)
        self.username.insert(0, cfg.get("username", "pi"))
        self.username.grid(row=2, column=1, sticky=tk.W, padx=(8, 0), pady=2)

        ttk.Label(ssh_frame, text="Password").grid(row=3, column=0, sticky=tk.W, pady=2)
        self.password = ttk.Entry(ssh_frame, show="*")
        self.password.insert(0, cfg.get("password", ""))
        self.password.grid(row=3, column=1, sticky=tk.EW, padx=(8, 0), pady=2)

        ttk.Label(ssh_frame, text="SSH key").grid(row=4, column=0, sticky=tk.W, pady=2)
        key_row = ttk.Frame(ssh_frame)
        key_row.grid(row=4, column=1, sticky=tk.EW, padx=(8, 0), pady=2)
        key_row.columnconfigure(0, weight=1)
        self.key_path = ttk.Entry(key_row)
        self.key_path.insert(0, cfg.get("key_path", ""))
        self.key_path.grid(row=0, column=0, sticky=tk.EW)
        ttk.Button(key_row, text="...", width=3, command=self._browse_key).grid(row=0, column=1, padx=(4, 0))

        self.target = tk.StringVar(value=cfg.get("target") if cfg.get("target") in TARGETS else "live")
        self._shown_target = self.target.get()
        target_row = ttk.Frame(root)
        target_row.grid(row=1, column=0, sticky=tk.EW, pady=(8, 0))
        ttk.Label(target_row, text="Target").pack(side=tk.LEFT)
        for key, t in TARGETS.items():
            ttk.Radiobutton(
                target_row, text=f"{t['label']} ({t['domain']})", value=key, variable=self.target, command=self._on_target
            ).pack(side=tk.LEFT, padx=(12, 0))
        self.branch_label = ttk.Label(target_row, text="")
        self.branch_label.pack(side=tk.RIGHT)

        app_frame = ttk.LabelFrame(root, text="Hockey on the Pi", padding=8)
        app_frame.grid(row=2, column=0, sticky=tk.EW, pady=(8, 0))
        app_frame.columnconfigure(1, weight=1)

        ttk.Label(app_frame, text="Remote folder").grid(row=0, column=0, sticky=tk.W, pady=2)
        self.remote_dir = ttk.Entry(app_frame)
        shown = target_settings(cfg, self._shown_target)
        self.remote_dir.insert(0, shown["remote_dir"])
        self.remote_dir.grid(row=0, column=1, sticky=tk.EW, padx=(8, 0), pady=2)

        ttk.Label(app_frame, text="App port").grid(row=1, column=0, sticky=tk.W, pady=2)
        self.app_port = ttk.Entry(app_frame, width=8)
        self.app_port.insert(0, shown["app_port"])
        self.app_port.grid(row=1, column=1, sticky=tk.W, padx=(8, 0), pady=2)

        ttk.Label(app_frame, text="Public name").grid(row=2, column=0, sticky=tk.W, pady=2)
        self.domain = ttk.Entry(app_frame)
        self.domain.insert(0, shown["domain"])
        self.domain.grid(row=2, column=1, sticky=tk.EW, padx=(8, 0), pady=2)

        ttk.Label(app_frame, text="Admin password").grid(row=3, column=0, sticky=tk.W, pady=2)
        self.admin_password = ttk.Entry(app_frame, show="*")
        self.admin_password.insert(0, shown["admin_password"])
        self.admin_password.grid(row=3, column=1, sticky=tk.EW, padx=(8, 0), pady=2)

        ttk.Label(
            app_frame,
            text="The site is built on this PC from the branch shown above, then copied to that folder. The service listens on 127.0.0.1 only. The admin password is for /admin (any length, any characters); left empty, the one already on the Pi is kept. Live and Test each keep their own folder, port, password and data.",
            wraplength=680,
        ).grid(row=4, column=0, columnspan=2, sticky=tk.W, pady=(6, 0))

        buttons = ttk.Frame(root)
        buttons.grid(row=3, column=0, sticky=tk.EW, pady=10)
        self.deploy_btn = ttk.Button(buttons, text="Deploy and start", command=self._on_deploy)
        self.deploy_btn.pack(side=tk.LEFT)
        self.upload_btn = ttk.Button(buttons, text="Upload files only", command=self._on_upload)
        self.upload_btn.pack(side=tk.LEFT, padx=(8, 0))
        self.restart_btn = ttk.Button(buttons, text="Restart service", command=self._on_restart)
        self.restart_btn.pack(side=tk.LEFT, padx=(8, 0))
        self.check_btn = ttk.Button(buttons, text="Check other sites", command=self._on_check)
        self.check_btn.pack(side=tk.LEFT, padx=(8, 0))

        ttk.Label(root, text="Log").grid(row=4, column=0, sticky=tk.W)
        self.log_box = scrolledtext.ScrolledText(root, height=18, wrap=tk.WORD, font=("Consolas", 9))
        self.log_box.grid(row=5, column=0, sticky=tk.NSEW, pady=(4, 0))
        root.columnconfigure(0, weight=1)
        root.rowconfigure(5, weight=1)
        self._show_branch()

        self._log_queue = queue.Queue()
        self.win.after(100, self._drain_log)
        for widget in (self.host, self.ssh_port, self.username, self.password, self.key_path, self.remote_dir, self.app_port, self.domain, self.admin_password):
            widget.bind("<KeyRelease>", lambda _event: self._schedule_save())

    def log(self, message):
        self._log_queue.put(message)
        print(message)

    def _drain_log(self):
        try:
            while True:
                message = self._log_queue.get_nowait()
                self.log_box.insert(tk.END, message + "\n")
                self.log_box.see(tk.END)
        except queue.Empty:
            pass
        self.win.after(100, self._drain_log)

    def _browse_key(self):
        path = filedialog.askopenfilename(title="SSH private key")
        if path:
            self.key_path.delete(0, tk.END)
            self.key_path.insert(0, path)
            self._save_config()

    def _show_branch(self):
        branch = current_branch()
        self.branch_label.configure(text=f"Branch: {branch}" if branch else "")

    def _on_target(self):
        """Another target: keep what was typed for the old one, show the new one's fields."""
        if self._busy:
            self.target.set(self._shown_target)
            return
        self._save_config()
        self._shown_target = self.target.get()
        shown = target_settings(load_config(), self._shown_target)
        for widget, name in ((self.remote_dir, "remote_dir"), (self.app_port, "app_port"), (self.domain, "domain"), (self.admin_password, "admin_password")):
            widget.delete(0, tk.END)
            widget.insert(0, shown[name])
        self._save_config()
        self._show_branch()

    def _schedule_save(self):
        if self._save_timer:
            self.win.after_cancel(self._save_timer)
        self._save_timer = self.win.after(500, self._save_config)

    def _save_config(self):
        data = load_config()
        data.update(
            {
                "host": self.host.get().strip(),
                "ssh_port": self.ssh_port.get().strip() or "22",
                "username": self.username.get().strip() or "pi",
                "password": self.password.get(),
                "key_path": self.key_path.get().strip(),
                "target": self._shown_target,
            }
        )
        t = TARGETS[self._shown_target]
        targets = dict(data.get("targets") or {})
        targets[self._shown_target] = {
            "remote_dir": self.remote_dir.get().strip(),
            "app_port": self.app_port.get().strip() or str(t["port"]),
            "domain": self.domain.get().strip() or t["domain"],
            "admin_password": self.admin_password.get(),
        }
        data["targets"] = targets
        # The old top-level fields were the live target's; they now live under "targets".
        for name in TARGET_FIELDS:
            data.pop(name, None)
        save_config(data)

    def _settings(self):
        key = self._shown_target
        target = TARGETS[key]
        try:
            ssh_port = int(self.ssh_port.get().strip() or "22")
            app_port = validate_port(int(self.app_port.get().strip() or str(target["port"])))
        except ValueError as exc:
            raise ValueError(str(exc) or "SSH port and app port must be numbers.") from exc
        username = self.username.get().strip() or "pi"
        host = self.host.get().strip()
        if not host:
            raise ValueError("Enter the Pi's host name or IP address.")
        password = self.password.get()
        key_path = self.key_path.get().strip()
        if not password and not (key_path and os.path.isfile(key_path)):
            raise ValueError("Enter the SSH password or choose a private key.")
        remote_dir = validate_remote_dir(self.remote_dir.get(), username)
        check_targets_apart(key, remote_dir, app_port, load_config())
        domain = self.domain.get().strip() or target["domain"]
        admin_password = validate_admin_password(self.admin_password.get())
        return {
            "target": target,
            "admin_password": admin_password,
            "host": host,
            "ssh_port": ssh_port,
            "username": username,
            "password": password,
            "key_path": key_path,
            "remote_dir": remote_dir,
            "app_port": app_port,
            "domain": domain,
        }

    def _set_busy(self, busy):
        self._busy = busy
        state = tk.DISABLED if busy else tk.NORMAL
        for button in (self.deploy_btn, self.upload_btn, self.restart_btn, self.check_btn):
            button.configure(state=state)

    def _start(self, title, work):
        if self._busy:
            return
        try:
            settings = self._settings()
        except ValueError as exc:
            messagebox.showerror("Hockey deploy", str(exc))
            return
        branch = current_branch()
        target = settings["target"]
        if target is TARGETS["live"] and branch and branch != "main":
            if not messagebox.askyesno(
                "Hockey deploy",
                f"You are on branch '{branch}', not main.\n\nPut this branch on the LIVE site ({target['domain']})?\n\nChoose Test to try a branch out first.",
            ):
                return
        self._save_config()
        self.log_box.delete("1.0", tk.END)
        self.log(f"{title} — {target['label']} ({target['domain']}){f', branch {branch}' if branch else ''}")
        self._set_busy(True)

        def runner():
            error = None
            try:
                work(settings)
            except Exception as exc:
                error = str(exc)
                self.log(f"FAILED: {error}")

            def finish():
                self._set_busy(False)
                if error:
                    messagebox.showerror("Hockey deploy", error)

            self.win.after(0, finish)

        threading.Thread(target=runner, daemon=True).start()

    def _confirm_host(self, host, fingerprint):
        """Asked from the working thread; the window itself shows the question."""
        answer = queue.Queue()

        def ask():
            answer.put(
                messagebox.askyesno(
                    "Hockey deploy",
                    f"First connection to {host}. Its key is:\n\n{fingerprint}\n\n"
                    "On the Pi, 'ssh-keygen -lf' on the matching /etc/ssh/ssh_host_*_key.pub shows the same. Trust this computer?",
                    default=messagebox.NO,
                )
            )

        self.win.after(0, ask)
        return answer.get()

    def _connect(self, settings):
        ssh = SSH(
            settings["host"],
            settings["ssh_port"],
            settings["username"],
            settings["password"],
            settings["key_path"],
            self._confirm_host,
        )
        self.log(f"Connecting to {settings['username']}@{settings['host']}:{settings['ssh_port']}...")
        ssh.connect()
        self.log("Connected.")
        return ssh

    def _on_deploy(self):
        def work(settings):
            build_site(self.log)
            ssh = self._connect(settings)
            try:
                target = settings["target"]
                before = snapshot(ssh, target)
                self.log("Other sites before deploy:")
                self.log(format_snapshot(*before, target))
                self.log(f"Uploading the built site to {settings['remote_dir']}...")
                upload_site(ssh, settings["remote_dir"], self.log)
                install_service(ssh, settings["remote_dir"], settings["app_port"], settings["admin_password"], self.log, target)
                after = snapshot(ssh, target)
                self.log("Other sites after deploy:")
                self.log(format_snapshot(*after, target))
                problems = neighbour_regressions(before, after, target)
                if problems:
                    raise RuntimeError(
                        "Hockey was updated, but a neighbouring service changed:\n" + "\n".join(problems)
                    )
                if after[0].get(target["service"]) != "active":
                    raise RuntimeError(f"The {target['service']} service is not active after install.")
                self.log(f"Hockey is serving http://127.0.0.1:{settings['app_port']}/ on the Pi.")
                if after[0].get("cloudflared") != "active":
                    self.log("cloudflared is not active. The public name will not answer until that service is running.")
                self.log(cloudflare_steps(settings["domain"], settings["app_port"]).rstrip())
            finally:
                ssh.close()

        self._start("Deploy and start the service", work)

    def _on_upload(self):
        def work(settings):
            build_site(self.log)
            ssh = self._connect(settings)
            try:
                self.log(f"Uploading the built site to {settings['remote_dir']}...")
                upload_site(ssh, settings["remote_dir"], self.log)
                self.log("Upload finished. Restart the service if serve.py changed; the pages are read from disk on each request.")
            finally:
                ssh.close()

        self._start("Upload the hockey site", work)

    def _on_restart(self):
        def work(settings):
            ssh = self._connect(settings)
            try:
                target = settings["target"]
                before = snapshot(ssh, target)
                self.log("Other sites before restart:")
                self.log(format_snapshot(*before, target))
                install_service(ssh, settings["remote_dir"], settings["app_port"], settings["admin_password"], self.log, target)
                after = snapshot(ssh, target)
                self.log("Other sites after restart:")
                self.log(format_snapshot(*after, target))
                problems = neighbour_regressions(before, after, target)
                if problems:
                    raise RuntimeError(
                        "Hockey was restarted, but a neighbouring service changed:\n" + "\n".join(problems)
                    )
            finally:
                ssh.close()

        self._start("Restart the service", work)

    def _on_check(self):
        def work(settings):
            ssh = self._connect(settings)
            try:
                units, ports = snapshot(ssh, settings["target"])
                self.log(format_snapshot(units, ports, settings["target"]))
                code, out, err = ssh.run("bash -lc 'command -v pm2 >/dev/null && pm2 status || true'")
                if out.strip():
                    self.log(out.rstrip())
                if units.get("cloudflared") != "active":
                    self.log("cloudflared is not active. The public names will not answer until that service is up.")
                self.log("Nothing was changed.")
            finally:
                ssh.close()

        self._start("Check the other sites", work)

    def run(self):
        self.win.protocol("WM_DELETE_WINDOW", self._on_close)
        self.win.mainloop()

    def _on_close(self):
        self._save_config()
        self.win.destroy()


if __name__ == "__main__":
    os.chdir(PROJECT_ROOT)
    DeployApp().run()
