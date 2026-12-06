"""Local HTTP server and static asset host for the HTML/CSS/JS readability UI."""

import argparse
from collections import defaultdict
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from threading import Event, Lock, Thread
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
import webbrowser

from code_readability_languages import CONFIG_LANGUAGES
from gdscript_readability import MODEL, RULES, report_project, score


APP_DIR = Path(__file__).resolve().parent
WORKSPACE_ROOT = APP_DIR.parent
PREFERRED_PORTS = range(18765, 18776)
MAX_PREVIEW_BYTES = 2 * 1024 * 1024
STYLE_WEIGHTS = {"COMMENT_HISTORY": 3, "COMMENT_BANNER": 2, "COMMENT_LONG": 1}
PLACEHOLDER_NAMES = {
    "aaa", "bbb", "foo", "bar", "baz", "tmp", "tmp1", "tmp2",
    "temp", "temp1", "temp2", "flag", "flag1", "flag2",
    "val1", "val2", "data", "data1", "data2", "xxx", "zzz",
}

STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "application/javascript; charset=utf-8"),
}


def style_weight(finding):
    if finding["rule"] == "NAME_OPAQUE":
        words = re.findall(r"[A-Za-z_][A-Za-z_0-9]*", finding["detail"])
        if words and words[-1].strip("_").lower() in PLACEHOLDER_NAMES:
            return 1
    return STYLE_WEIGHTS.get(finding["rule"], 0)


def enrich_report(report):
    """Attach style signals to the original audit without interpreting authorship."""
    findings_by_path = defaultdict(list)
    for finding in report["findings"]:
        finding["style_weight"] = style_weight(finding)
        findings_by_path[finding["path"]].append(finding)
    for row in report["files"]:
        hits = [finding for finding in findings_by_path[row["path"]] if finding["style_weight"]]
        row["style_hits"] = len(hits)
        row["style_points"] = sum(finding["style_weight"] for finding in hits)
        row["style_score"] = score(row["style_points"], max(100, row["code_lines"]))
    report["style_model"] = {
        "meaning": "可见的模板式写法线索，不能用于判断代码作者。",
        "normalization": "线索权重合计 ÷ max(代码行数, 100) × 1000",
        "weights": {**STYLE_WEIGHTS, "PLACEHOLDER_NAME": 1},
    }
    return findings_by_path


def default_scan_root():
    wot_dir = WORKSPACE_ROOT / "WOT 1115 2" / "WOT 1115"
    if wot_dir.is_dir():
        return wot_dir
    return WORKSPACE_ROOT


def discover_recent_dirs(primary_root):
    dirs = [str(primary_root)]
    seen = {str(primary_root.resolve())}
    try:
        for child in sorted(WORKSPACE_ROOT.iterdir(), key=lambda p: p.name.casefold()):
            if not child.is_dir() or child.name == APP_DIR.name or child.name.startswith("."):
                continue
            candidates = [child]
            nested = child / child.name
            if nested.is_dir():
                candidates.append(nested)
            for candidate in candidates:
                resolved = str(candidate.resolve())
                if resolved not in seen and ((candidate / "project.godot").is_file() or (candidate / "tool").is_dir()):
                    seen.add(resolved)
                    dirs.append(resolved)
    except OSError:
        pass
    return dirs[:6]


def read_text_lines_safe(target):
    raw = target.read_bytes()
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return raw.decode(encoding).splitlines()
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace").splitlines()


def reveal_in_explorer(path):
    executable = Path(os.environ.get("WINDIR", r"C:\Windows")) / "explorer.exe"
    subprocess.Popen(f'explorer.exe /select,"{path}"', executable=str(executable))


def open_with_default_app(path):
    if os.name == "nt":
        os.startfile(str(path))  # type: ignore[attr-defined]
    else:
        subprocess.Popen(["xdg-open", str(path)])


def resolve_confined_file(root_str, rel_path):
    if not root_str or not rel_path:
        raise PermissionError("缺少目录或文件路径参数。")
    root = Path(root_str).expanduser().resolve()
    if not root.is_dir():
        raise FileNotFoundError(f"扫描目录不存在：{root}")
    target = (root / rel_path).resolve()
    if not target.is_relative_to(root):
        raise PermissionError("拒绝访问扫描目录之外的路径。")
    if not target.is_file():
        raise FileNotFoundError(f"文件不存在或已被移动：{target}")
    return root, target


class ServerState:
    def __init__(self, default_root, auto_shutdown=True):
        self.default_root = default_root.resolve()
        self.recent_dirs = discover_recent_dirs(self.default_root)
        self.auto_shutdown = auto_shutdown
        self.port = 0
        self.lock = Lock()
        self.browse_lock = Lock()
        self.has_client = False
        self.last_ping = time.monotonic()
        self.bye_at = None
        self.stop_event = Event()

    def mark_ping(self):
        with self.lock:
            self.has_client = True
            self.last_ping = time.monotonic()
            self.bye_at = None

    def mark_bye(self):
        with self.lock:
            self.has_client = True
            self.bye_at = time.monotonic()


def make_handler(state):
    class ReadabilityHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format_str, *args):
            # Suppress noisy stdout access logs when launched without console.
            pass

        def send_json(self, status_code, payload):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def send_bytes(self, status_code, content_type, data):
            self.send_response(status_code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def read_json_body(self):
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                raise ValueError("无效的 Content-Length。")
            if length > 4 * 1024 * 1024:
                raise ValueError("请求体过大。")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            if not raw.strip():
                return {}
            data = json.loads(raw.decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("JSON 请求体必须是对象。")
            return data

        def verify_origin(self):
            origin = self.headers.get("Origin")
            if not origin:
                return True
            allowed = {
                f"http://127.0.0.1:{state.port}",
                f"http://localhost:{state.port}",
            }
            return origin in allowed

        def do_GET(self):
            parsed = urlparse(self.path)
            route = parsed.path
            if route in STATIC_FILES:
                filename, content_type = STATIC_FILES[route]
                asset = APP_DIR / filename
                if not asset.is_file():
                    self.send_json(404, {"error": f"资源不存在：{filename}"})
                    return
                self.send_bytes(200, content_type, asset.read_bytes())
                return

            if route == "/api/config":
                state.mark_ping()
                self.send_json(
                    200,
                    {
                        "mode": "server",
                        "defaultRoot": str(state.default_root),
                        "model": MODEL,
                        "rules": {
                            rule_id: {"name": name, "weight": weight}
                            for rule_id, (name, weight) in RULES.items()
                        },
                        "configLanguages": sorted(CONFIG_LANGUAGES),
                        "styleWeights": STYLE_WEIGHTS,
                        "recentDirs": state.recent_dirs,
                    },
                )
                return

            self.send_json(404, {"error": f"未知路径：{route}"})

        def do_POST(self):
            if not self.verify_origin():
                self.send_json(403, {"error": "拒绝来自非本机同源的请求。"})
                return

            parsed = urlparse(self.path)
            route = parsed.path

            try:
                body = self.read_json_body()
            except (ValueError, UnicodeDecodeError, json.JSONDecodeError) as error:
                self.send_json(400, {"error": str(error)})
                return

            if route == "/api/ping":
                state.mark_ping()
                self.send_json(200, {"ok": True})
                return

            if route == "/api/bye":
                state.mark_bye()
                self.send_json(200, {"ok": True})
                return

            if route == "/api/scan":
                state.mark_ping()
                raw_root = str(body.get("root") or state.default_root).strip()
                target_root = Path(raw_root).expanduser().resolve()
                if not target_root.is_dir():
                    self.send_json(400, {"error": f"扫描目录不可用：{target_root}"})
                    return
                started = time.perf_counter()
                try:
                    report = report_project(target_root, [])
                    enrich_report(report)
                except Exception as error:
                    self.send_json(400, {"error": str(error)})
                    return
                elapsed = round(time.perf_counter() - started, 3)
                self.send_json(200, {"report": report, "elapsed": elapsed})
                return

            if route == "/api/browse":
                state.mark_ping()
                initial = str(body.get("initialDir") or state.default_root).strip()
                initial_path = Path(initial).expanduser()
                if not initial_path.is_dir():
                    initial_path = state.default_root
                selected = self.pick_directory(str(initial_path))
                self.send_json(200, {"path": selected})
                return

            if route == "/api/file":
                state.mark_ping()
                try:
                    _root, target = resolve_confined_file(body.get("root", ""), body.get("path", ""))
                    if target.stat().st_size > MAX_PREVIEW_BYTES:
                        self.send_json(413, {"error": "文件超过 2 MB，请使用外部编辑器打开查看。"})
                        return
                    lines = read_text_lines_safe(target)
                except PermissionError as error:
                    self.send_json(403, {"error": str(error)})
                    return
                except (OSError, FileNotFoundError) as error:
                    self.send_json(400, {"error": str(error)})
                    return
                self.send_json(200, {"path": body.get("path", ""), "lines": lines, "totalLines": len(lines)})
                return

            if route == "/api/reveal":
                state.mark_ping()
                try:
                    _root, target = resolve_confined_file(body.get("root", ""), body.get("path", ""))
                    reveal_in_explorer(target)
                except PermissionError as error:
                    self.send_json(403, {"error": str(error)})
                    return
                except OSError as error:
                    self.send_json(400, {"error": str(error)})
                    return
                self.send_json(200, {"ok": True})
                return

            if route == "/api/open":
                state.mark_ping()
                try:
                    _root, target = resolve_confined_file(body.get("root", ""), body.get("path", ""))
                    open_with_default_app(target)
                except PermissionError as error:
                    self.send_json(403, {"error": str(error)})
                    return
                except OSError as error:
                    self.send_json(400, {"error": str(error)})
                    return
                self.send_json(200, {"ok": True})
                return

            self.send_json(404, {"error": f"未知接口：{route}"})

        @staticmethod
        def pick_directory(initial_dir):
            with state.browse_lock:
                import tkinter as tk
                from tkinter import filedialog

                tk_root = tk.Tk()
                tk_root.withdraw()
                try:
                    tk_root.attributes("-topmost", True)
                except tk.TclError:
                    pass
                try:
                    selected = filedialog.askdirectory(initialdir=initial_dir, parent=tk_root)
                finally:
                    tk_root.destroy()
                return selected or ""

    return ReadabilityHandler


def bind_server(handler_cls, preferred_port):
    if preferred_port:
        return ThreadingHTTPServer(("127.0.0.1", preferred_port), handler_cls)
    for candidate in PREFERRED_PORTS:
        try:
            return ThreadingHTTPServer(("127.0.0.1", candidate), handler_cls)
        except OSError:
            continue
    return ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)


def shutdown_watcher(server, state):
    while not state.stop_event.wait(2.0):
        if not state.auto_shutdown:
            continue
        now = time.monotonic()
        with state.lock:
            has_client = state.has_client
            last_ping = state.last_ping
            bye_at = state.bye_at
        if not has_client:
            continue
        if bye_at is not None and (now - bye_at) >= 8.0 and last_ping <= bye_at:
            break
        if (now - last_ping) >= 35.0:
            break
    server.shutdown()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=default_scan_root(), help="默认扫描目录")
    parser.add_argument("--port", type=int, default=0, help="指定监听端口（默认自动选择）")
    parser.add_argument("--no-browser", action="store_true", help="启动后不自动打开浏览器")
    parser.add_argument("--no-autoshutdown", action="store_true", help="禁用空闲自动退出")
    options = parser.parse_args()

    initial_root = options.root.expanduser().resolve()
    if not initial_root.is_dir():
        initial_root = WORKSPACE_ROOT

    state = ServerState(initial_root, auto_shutdown=not options.no_autoshutdown)
    server = bind_server(make_handler(state), options.port)
    state.port = server.server_address[1]
    url = f"http://127.0.0.1:{state.port}/"

    if not options.no_browser:
        Thread(target=lambda: (time.sleep(0.15), webbrowser.open(url)), daemon=True).start()

    watcher = Thread(target=shutdown_watcher, args=(server, state), daemon=True)
    watcher.start()

    print(f"READABILITY_SERVER_URL={url}", flush=True)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        state.stop_event.set()
        server.server_close()


if __name__ == "__main__":
    main()
