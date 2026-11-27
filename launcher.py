"""
Field Hockey launcher.

Starts the game's web server, opens the browser at the game, and shows all
output (server messages, build/type errors, and errors from the browser) in a
terminal-style log window.

Run:  python launcher.py      (or double-click; use pythonw to hide the console)
Needs: Python 3.8+ (Tkinter is included) and Node.js.
"""

from __future__ import annotations

import os
import queue
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from datetime import datetime
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, ttk
from tkinter.scrolledtext import ScrolledText

ROOT = Path(__file__).resolve().parent
VITE = ROOT / "node_modules" / "vite" / "bin" / "vite.js"
TSC = ROOT / "node_modules" / "typescript" / "bin" / "tsc"
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
URL = re.compile(r"(https?://(?:localhost|127\.0\.0\.1):\d+/?)")
IS_WIN = sys.platform == "win32"

# Colours for the log view.
BG = "#0d1117"
FG = "#c9d1d9"
COLORS = {
    "error": "#ff7b72",
    "warn": "#e3b341",
    "ok": "#56d364",
    "info": "#79c0ff",
    "browser": "#d2a8ff",
    "dim": "#6e7681",
    "cmd": "#ffa657",
}


def find_node() -> str | None:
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
        if candidate.exists():
            return str(candidate)
    return None


def find_npm(node: str) -> list[str] | None:
    """npm as a command line: prefer npm-cli.js next to node so PATH doesn't matter."""
    cli = Path(node).parent / "node_modules" / "npm" / "bin" / "npm-cli.js"
    if cli.exists():
        return [node, str(cli)]
    npm = shutil.which("npm.cmd" if IS_WIN else "npm") or shutil.which("npm")
    return [npm] if npm else None


def port_in_use(port: int) -> bool:
    """True if anything listens on the port over IPv4 or IPv6.

    Checking only 127.0.0.1 is not enough: on Windows another dev server often
    listens on [::1] (IPv6 localhost) and would then "share" the port number.
    """
    for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        try:
            with socket.socket(family, socket.SOCK_STREAM) as s:
                s.settimeout(0.25)
                if s.connect_ex((host, port)) == 0:
                    return True
        except OSError:
            continue
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", port))
    except OSError:
        return True
    return False


def free_port(start: int) -> int:
    for port in range(start, start + 50):
        if not port_in_use(port):
            return port
    return start


def classify(line: str) -> str:
    low = line.lower()
    if line.startswith("[browser error]"):
        return "error"
    if line.startswith("[browser warn]"):
        return "warn"
    if line.startswith("[browser"):
        return "browser"
    if re.search(r"\berror\b|error ts\d+|failed|exception|cannot find|✘|\bx \[error\]", low):
        return "error"
    if re.search(r"\bwarn(ing)?\b|\(!\)", low):
        return "warn"
    if re.search(r"✓|ready in|built in|hmr update|page reload", low):
        return "ok"
    if "local:" in low or "network:" in low:
        return "info"
    return ""


class Launcher:
    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.node = find_node()
        self.proc: subprocess.Popen[str] | None = None
        self.lines: queue.Queue[tuple[str, str]] = queue.Queue()
        self.url: str | None = None
        self.opened = False
        self.busy = False
        self.errors = 0
        self.stopping = False

        root.title("Field Hockey — Launcher")
        root.geometry("980x620")
        root.minsize(720, 420)
        root.configure(bg=BG)
        self._build_ui()
        root.protocol("WM_DELETE_WINDOW", self.on_close)
        root.after(50, self._drain)

        self.log("Field Hockey launcher", "info")
        self.log(f"Project: {ROOT}", "dim")
        if self.node:
            self.log(f"Node.js: {self.node}", "dim")
        else:
            self.log("Node.js was not found. Install it from https://nodejs.org and restart the launcher.", "error")
        root.after(300, self.start)

    # ------------------------------------------------------------------ UI

    def _build_ui(self) -> None:
        style = ttk.Style()
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass
        style.configure("Top.TFrame", background="#161b22")
        style.configure("Top.TLabel", background="#161b22", foreground=FG, font=("Segoe UI", 10))
        style.configure("Url.TLabel", background="#161b22", foreground=COLORS["info"], font=("Segoe UI", 10, "underline"))
        style.configure("TCheckbutton", background="#161b22", foreground=FG)
        style.map("TCheckbutton", background=[("active", "#161b22")])
        style.configure("TButton", padding=(10, 4))

        top = ttk.Frame(self.root, style="Top.TFrame", padding=(10, 8))
        top.pack(fill="x")

        self.dot = tk.Canvas(top, width=14, height=14, bg="#161b22", highlightthickness=0)
        self.dot_id = self.dot.create_oval(2, 2, 12, 12, fill=COLORS["dim"], outline="")
        self.dot.pack(side="left")
        self.status = ttk.Label(top, text="Stopped", style="Top.TLabel", width=14)
        self.status.pack(side="left", padx=(6, 10))

        self.url_label = ttk.Label(top, text="", style="Url.TLabel", cursor="hand2")
        self.url_label.pack(side="left")
        self.url_label.bind("<Button-1>", lambda _e: self.open_browser())

        self.err_label = ttk.Label(top, text="", style="Top.TLabel")
        self.err_label.pack(side="left", padx=12)

        self.mode = tk.StringVar(value="Development (live reload)")
        mode_box = ttk.Combobox(
            top,
            textvariable=self.mode,
            state="readonly",
            width=24,
            values=["Development (live reload)", "Production (build + preview)"],
        )
        mode_box.pack(side="right")
        ttk.Label(top, text="Mode:", style="Top.TLabel").pack(side="right", padx=(10, 4))
        self.auto_open = tk.BooleanVar(value=True)
        ttk.Checkbutton(top, text="Open browser automatically", variable=self.auto_open).pack(side="right", padx=10)

        bar = ttk.Frame(self.root, style="Top.TFrame", padding=(10, 0, 10, 8))
        bar.pack(fill="x")
        self.btn_start = ttk.Button(bar, text="▶ Start", command=self.start)
        self.btn_stop = ttk.Button(bar, text="■ Stop", command=self.stop)
        self.btn_restart = ttk.Button(bar, text="↻ Restart", command=self.restart)
        self.btn_open = ttk.Button(bar, text="🌐 Open game", command=self.open_browser)
        self.btn_check = ttk.Button(bar, text="✓ Type-check", command=self.typecheck)
        for b in (self.btn_start, self.btn_stop, self.btn_restart, self.btn_open, self.btn_check):
            b.pack(side="left", padx=(0, 6))
        ttk.Button(bar, text="Save log…", command=self.save_log).pack(side="right")
        ttk.Button(bar, text="Clear", command=self.clear).pack(side="right", padx=6)
        self.wrap = tk.BooleanVar(value=True)
        ttk.Checkbutton(bar, text="Wrap", variable=self.wrap, command=self._toggle_wrap).pack(side="right", padx=6)

        self.text = ScrolledText(
            self.root,
            bg=BG,
            fg=FG,
            insertbackground=FG,
            font=("Cascadia Mono", 10) if IS_WIN else ("Menlo", 11),
            wrap="word",
            borderwidth=0,
            padx=10,
            pady=8,
        )
        self.text.pack(fill="both", expand=True)
        for tag, color in COLORS.items():
            self.text.tag_configure(tag, foreground=color)
        self.text.tag_configure("time", foreground="#484f58")
        self.text.configure(state="disabled")
        self._refresh_buttons()

    def _toggle_wrap(self) -> None:
        self.text.configure(wrap="word" if self.wrap.get() else "none")

    def _set_status(self, text: str, color: str) -> None:
        self.status.configure(text=text)
        self.dot.itemconfigure(self.dot_id, fill=color)

    def _refresh_buttons(self) -> None:
        running = self.proc is not None or self.busy
        self.btn_start.state(["disabled"] if running or not self.node else ["!disabled"])
        self.btn_stop.state(["!disabled"] if running else ["disabled"])
        self.btn_restart.state(["!disabled"] if self.node else ["disabled"])
        self.btn_open.state(["!disabled"] if self.url else ["disabled"])
        self.btn_check.state(["disabled"] if self.busy or not self.node else ["!disabled"])

    # ------------------------------------------------------------------ log

    def log(self, line: str, tag: str | None = None) -> None:
        self.lines.put((line, tag if tag is not None else classify(line)))

    def _drain(self) -> None:
        batch = 0
        if not self.lines.empty():
            at_bottom = self.text.yview()[1] > 0.995
            self.text.configure(state="normal")
            while not self.lines.empty() and batch < 500:
                line, tag = self.lines.get_nowait()
                batch += 1
                if tag == "error":
                    self.errors += 1
                self.text.insert("end", datetime.now().strftime("%H:%M:%S "), "time")
                self.text.insert("end", line + "\n", tag or ())
            # Keep the log from growing without bound.
            count = int(self.text.index("end-1c").split(".")[0])
            if count > 5000:
                self.text.delete("1.0", f"{count - 5000}.0")
            self.text.configure(state="disabled")
            if at_bottom:
                self.text.see("end")
            self.err_label.configure(text=f"⚠ {self.errors} error(s)" if self.errors else "")
        self.root.after(50, self._drain)

    def clear(self) -> None:
        self.text.configure(state="normal")
        self.text.delete("1.0", "end")
        self.text.configure(state="disabled")
        self.errors = 0
        self.err_label.configure(text="")

    def save_log(self) -> None:
        path = filedialog.asksaveasfilename(
            defaultextension=".txt",
            initialfile=f"hockey-log-{datetime.now():%Y%m%d-%H%M%S}.txt",
            filetypes=[("Text", "*.txt")],
        )
        if path:
            Path(path).write_text(self.text.get("1.0", "end"), encoding="utf-8")
            self.log(f"Log saved to {path}", "ok")

    # ------------------------------------------------------------------ processes

    def _popen(self, args: list[str]) -> subprocess.Popen[str]:
        env = dict(os.environ, FORCE_COLOR="0", NO_COLOR="1", BROWSER="none")
        flags = 0
        if IS_WIN:
            flags = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
        return subprocess.Popen(
            args,
            cwd=ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=env,
            creationflags=flags,
            start_new_session=not IS_WIN,
        )

    def _run_step(self, args: list[str], title: str) -> int:
        """Run a command to completion (in a worker thread), streaming its output."""
        self.log(f"$ {title}", "cmd")
        proc = self._popen(args)
        self.proc = proc
        assert proc.stdout
        for raw in proc.stdout:
            line = ANSI.sub("", raw.rstrip())
            if line.strip():
                self.log(line)
        code = proc.wait()
        if self.proc is proc:
            self.proc = None
        return code

    def _ensure_deps(self) -> bool:
        if VITE.exists():
            return True
        npm = find_npm(self.node or "node")
        if not npm:
            self.log("node_modules is missing and npm was not found. Run 'npm install' in the project folder.", "error")
            return False
        self.log("First run: installing dependencies (npm install)…", "info")
        code = self._run_step([*npm, "install"], "npm install")
        if code != 0 or not VITE.exists():
            self.log(f"npm install failed (exit code {code}).", "error")
            return False
        return True

    def start(self) -> None:
        if self.proc or self.busy or not self.node:
            return
        self.busy = True
        self.stopping = False
        self.url = None
        self.opened = False
        self.url_label.configure(text="")
        self._set_status("Starting…", COLORS["warn"])
        self._refresh_buttons()
        production = self.mode.get().startswith("Production")
        threading.Thread(target=self._serve, args=(production,), daemon=True).start()

    def _serve(self, production: bool) -> None:
        node = self.node or "node"
        try:
            if not self._ensure_deps():
                self._finished("Failed")
                return
            if production:
                if self._run_step([node, str(TSC), "--noEmit"], "tsc --noEmit (type-check)") != 0:
                    self.log("Type errors found — fix them or use Development mode.", "error")
                    self._finished("Build failed")
                    return
                if self.stopping:
                    return self._finished("Stopped")
                if self._run_step([node, str(VITE), "build"], "vite build") != 0:
                    self.log("Build failed.", "error")
                    self._finished("Build failed")
                    return
                if self.stopping:
                    return self._finished("Stopped")
            preferred = 4173 if production else 5173
            port = free_port(preferred)
            if port != preferred:
                self.log(f"Port {preferred} is already in use by another program — using {port}.", "warn")
            cmd = [node, str(VITE), "preview" if production else "", "--port", str(port), "--strictPort", "--host", "127.0.0.1"]
            cmd = [c for c in cmd if c]
            self.log(f"$ vite {'preview' if production else 'dev server'} on port {port}", "cmd")
            proc = self._popen(cmd)
            self.proc = proc
            self.busy = False
            self.root.after(0, self._refresh_buttons)
            assert proc.stdout
            for raw in proc.stdout:
                line = ANSI.sub("", raw.rstrip())
                if not line.strip():
                    continue
                self.log(line)
                if self.url is None:
                    match = URL.search(line)
                    if match:
                        # Use the address exactly as printed: "localhost" may resolve to IPv6
                        # and reach a different server than the one we just started.
                        self.url = match.group(1)
                        self.root.after(0, self._on_ready)
            code = proc.wait()
            if self.proc is proc:
                self.proc = None
            if self.stopping:
                self._finished("Stopped")
            else:
                self.log(f"Server exited with code {code}.", "error" if code else "dim")
                self._finished("Exited")
        except Exception as exc:  # noqa: BLE001 - show anything that goes wrong
            self.log(f"Launcher error: {exc!r}", "error")
            self._finished("Failed")

    def _on_ready(self) -> None:
        if not self.url:
            return
        self._set_status("Running", COLORS["ok"])
        self.url_label.configure(text=self.url)
        self._refresh_buttons()
        if self.auto_open.get() and not self.opened:
            self.opened = True
            self.open_browser()

    def _finished(self, status: str) -> None:
        def ui() -> None:
            self.busy = False
            self.proc = None
            self.url = None
            self.url_label.configure(text="")
            color = COLORS["dim"] if status == "Stopped" else COLORS["error"]
            self._set_status(status, color)
            self._refresh_buttons()

        self.root.after(0, ui)

    def _kill(self, proc: subprocess.Popen[str]) -> None:
        if proc.poll() is not None:
            return
        try:
            if IS_WIN:
                subprocess.run(
                    ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
            else:
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        except Exception:  # noqa: BLE001
            proc.kill()

    def stop(self) -> None:
        self.stopping = True
        proc = self.proc
        if proc:
            self.log("Stopping server…", "dim")
            self._kill(proc)
        elif self.busy:
            self.log("Will stop after the current step.", "dim")
        self._set_status("Stopping…", COLORS["warn"])

    def restart(self) -> None:
        def wait_then_start() -> None:
            if self.proc is not None or self.busy:
                self.root.after(150, wait_then_start)
            else:
                self.start()

        if self.proc or self.busy:
            self.stop()
        wait_then_start()

    def open_browser(self) -> None:
        url = self.url
        if not url:
            self.log("The server is not running yet — press Start first.", "warn")
            return
        self.log(f"Opening {url} …", "dim")
        errors: list[str] = []
        if IS_WIN:
            # 1) Windows file association (default browser).
            try:
                os.startfile(url)  # type: ignore[attr-defined]
                return
            except OSError as exc:
                errors.append(f"startfile: {exc}")
            # 2) The shell's "start" command.
            try:
                subprocess.Popen(["cmd", "/c", "start", "", url], creationflags=subprocess.CREATE_NO_WINDOW)
                return
            except OSError as exc:
                errors.append(f"start: {exc}")
        # 3) Python's generic browser support (macOS / Linux, or last resort).
        try:
            if webbrowser.open(url, new=2):
                return
            errors.append("webbrowser.open returned False")
        except webbrowser.Error as exc:
            errors.append(f"webbrowser: {exc}")
        self.log(f"Could not open a browser ({'; '.join(errors)}). Open {url} manually.", "error")
        self.root.clipboard_clear()
        self.root.clipboard_append(url)
        self.log("The address has been copied to the clipboard.", "info")

    def typecheck(self) -> None:
        if not self.node or self.busy:
            return
        node = self.node

        def run() -> None:
            started = time.time()
            proc = self._popen([node, str(TSC), "--noEmit", "--pretty", "false"])
            assert proc.stdout
            self.log("$ tsc --noEmit (type-check)", "cmd")
            for raw in proc.stdout:
                line = ANSI.sub("", raw.rstrip())
                if line.strip():
                    self.log(line)
            code = proc.wait()
            secs = time.time() - started
            if code == 0:
                self.log(f"Type-check passed ({secs:.1f}s).", "ok")
            else:
                self.log(f"Type-check found problems ({secs:.1f}s).", "error")

        threading.Thread(target=run, daemon=True).start()

    def on_close(self) -> None:
        self.stopping = True
        if self.proc:
            self._kill(self.proc)
        self.root.destroy()


def main() -> None:
    if IS_WIN:
        try:  # crisp text on high-DPI screens
            import ctypes

            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except Exception:  # noqa: BLE001
            pass
    root = tk.Tk()
    Launcher(root)
    root.mainloop()


if __name__ == "__main__":
    main()
