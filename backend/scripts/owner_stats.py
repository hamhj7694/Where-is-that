"""Run the private viewer on this PC. Production credentials stay in a CLI child process."""
from __future__ import annotations

import json
import os
import secrets
import shutil
import subprocess
import sys
import time
import webbrowser
from datetime import datetime
from http.cookies import SimpleCookie, CookieError
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
STAGE = ROOT / ".vercel-stage" / "upload"
APP = ROOT / "backend" / "app"
PANEL = "/owner/api"
LIFETIME = 3600


def worker():
    """Only aggregate SELECT queries can run. No SQL or arguments come from the viewer."""
    url = urlsplit(os.environ.pop("TURSO_DATABASE_URL", ""))
    key = os.environ.pop("TURSO_AUTH_TOKEN", "")
    if (not key or url.scheme not in ("libsql", "https", "wss") or url.username or url.password
            or not url.hostname or not url.hostname.endswith(".turso.io")):
        raise RuntimeError("No production database")
    sys.path.insert(0, str(ROOT / "backend"))
    from app.owner_report import KST, build_report
    try:
        import libsql
    except ModuleNotFoundError:
        sys.path.insert(0, str(ROOT / ".vercel-stage" / "qa-libsql-0111"))
        import libsql

    def connect():
        return libsql.connect("https://" + url.hostname, auth_token=key, timeout=8)

    for request in sys.stdin:
        if request.strip() != "refresh":
            break
        try:
            result = build_report(connect, datetime.now(KST))
            print("REPORT " + json.dumps(result, ensure_ascii=True), flush=True)
        except Exception:
            print("REPORT null", flush=True)


def cli_command():
    # Reuse the installed Vercel CLI. Never download packages at dashboard startup.
    if json.loads((STAGE / ".vercel/project.json").read_text("utf-8"))["projectName"] != "dasichatda":
        raise RuntimeError("Wrong project")
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node is not installed")
    candidates = []
    executable = shutil.which("vercel.cmd")
    if executable:
        candidates.append(Path(executable).parent / "node_modules/vercel")
    if os.environ.get("LOCALAPPDATA"):
        cache = Path(os.environ["LOCALAPPDATA"]) / "npm-cache/_npx"
        candidates.extend(cache.glob("*/node_modules/vercel"))
    for package in candidates:
        cli = package / "dist/vc.js"
        if not cli.is_file():
            continue
        manifest = json.loads((package / "package.json").read_text(encoding="utf-8"))
        if manifest.get("name") == "vercel" and manifest.get("version") == "68.9.0":
            return [node, str(cli), "env", "run", "--cwd", str(STAGE), "-e", "production",
                    "--", sys.executable, "-I", "-B", str(Path(__file__).resolve()), "--worker"]
    raise RuntimeError("Install Vercel CLI 68.9.0")


class Reports:
    def __init__(self):
        self.child = subprocess.Popen(cli_command(), cwd=STAGE, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.cached = None
        self.updated = 0.0

    def read(self):
        if self.cached is not None and time.monotonic() - self.updated < 3:
            return self.cached
        self.child.stdin.write(b"refresh\n")
        self.child.stdin.flush()
        for line in self.child.stdout:
            if not line.startswith(b"REPORT "):
                continue
            data = json.loads(line[7:])
            if not data or len(data["days"]) != 30:
                break
            self.cached = json.dumps(data).encode("ascii")
            self.updated = time.monotonic()
            return self.cached
        raise RuntimeError("Cannot load the report")

    def close(self):
        self.child.stdin.close()
        try:
            self.child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.child.terminate()


class Viewer(HTTPServer):
    def __init__(self, reports, pair=False):
        super().__init__(("127.0.0.1", 0), ViewerRequest)
        self.timeout = 1
        self.host = "127.0.0.1:" + str(self.server_port)
        self.origin = "http://" + self.host
        self.reports = reports
        self.cookie = "owner_" + secrets.token_hex(8)
        self.session = secrets.token_urlsafe(32)
        self.entry = "/owner/pair" if pair else "/owner/start/" + secrets.token_urlsafe(32)
        self.approved = False
        self.deadline = time.monotonic() + 120
        self.html = (APP / "analytics.html").read_text(encoding="utf-8").replace("url(/fonts/", "url(/owner/fonts/")
        self.font = (ROOT / "frontend/public/fonts/PretendardVariable.woff2").read_bytes()

    def get_request(self):
        conn, peer = super().get_request()
        conn.settimeout(3)
        return conn, peer

    def handle_error(self, request, client_address):
        # Never write an entry URL or an HTTP header into a local log.
        pass


class ViewerRequest(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, data=b"", mime="text/plain; charset=utf-8", **headers):
        self.send_response(status)
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    def trusted(self):
        return (time.monotonic() < self.server.deadline and self.headers.get("Host") == self.server.host
                and self.headers.get("Sec-Fetch-Site") in ("none", "same-origin")
                and self.headers.get("Origin", self.server.origin) == self.server.origin)

    def signed(self):
        if not self.server.approved:
            return False
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", "")).get(self.server.cookie)
            return bool(cookie and cookie.value.isascii() and secrets.compare_digest(cookie.value, self.server.session))
        except CookieError:
            return False

    def do_GET(self):
        s = self.server
        if not self.trusted():
            return self.reply(404)
        if self.path == s.entry and self.headers.get("Sec-Fetch-Site") == "none" and not self.headers.get("Referer"):
            if self.headers.get("Sec-Fetch-Mode") != "navigate" or self.headers.get("Sec-Fetch-Dest") != "document":
                return self.reply(404)
            s.entry = None
            if self.path == "/owner/pair":
                # A manually chosen browser must be confirmed from the launch terminal.
                challenge = str(secrets.randbelow(900000) + 100000)
                self.reply(200, ("이 PC의 통계 실행 창에 연결 번호 " + challenge +
                                 "을 입력한 뒤 이 페이지를 새로고침하세요.").encode("utf-8"),
                           **{"Set-Cookie": self.session_cookie()})
                try:
                    answer = input("브라우저에 표시된 연결 번호를 입력하세요. ").strip()
                except EOFError:
                    answer = ""
                if answer != challenge or time.monotonic() >= s.deadline:
                    s.deadline = 0
                    return
                print("연결했습니다. 브라우저를 새로고침하세요.", flush=True)
                s.approved = True
                s.deadline = time.monotonic() + LIFETIME
                return
            s.approved = True
            s.deadline = time.monotonic() + LIFETIME
            return self.reply(303, Location="/owner", **{"Set-Cookie": self.session_cookie()})
        if not self.signed():
            return self.reply(404)
        if self.path == "/owner/pair":
            return self.reply(303, Location="/owner")
        if self.path == "/owner":
            nonce = secrets.token_urlsafe(24)
            expires = int((time.time() + s.deadline - time.monotonic()) * 1000)
            html = s.html.replace("__NONCE__", nonce).replace('<html lang="ko">', f'<html lang="ko" data-expires="{expires}">')
            policy = (f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; "
                      "connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
            return self.reply(200, html.encode("utf-8"), "text/html; charset=utf-8", **{"Content-Security-Policy": policy})
        if self.headers.get("Sec-Fetch-Site") != "same-origin":
            return self.reply(404)
        if self.path == "/owner/fonts/PretendardVariable.woff2":
            return self.reply(200, s.font, "font/woff2")
        if self.path == PANEL + "/data":
            try:
                report = s.reports.read()
            except (OSError, ValueError, RuntimeError):
                return self.reply(503)
            # A slow refresh may outlive the session that requested it.
            if not self.trusted() or not self.signed():
                return self.reply(404)
            return self.reply(200, report, "application/json")
        self.reply(404)

    def session_cookie(self):
        return f"{self.server.cookie}={self.server.session}; HttpOnly; SameSite=Strict; Path=/owner; Max-Age={LIFETIME}"

    def do_POST(self):
        if not (self.trusted() and self.signed() and self.headers.get("Origin") == self.server.origin
                and self.path == PANEL + "/logout"):
            return self.reply(404)
        self.server.approved = False
        self.server.deadline = 0
        self.reply(204, **{"Set-Cookie": self.server.cookie + "=; HttpOnly; SameSite=Strict; Path=/owner; Max-Age=0"})


def main():
    if sys.argv[1:] == ["--worker"]:
        worker()
        return
    print("다시찾다 운영 통계를 연결하고 있습니다.", flush=True)
    reports = Reports()
    try:
        first = json.loads(reports.read())
        if sys.argv[1:] == ["--check"]:
            print(json.dumps({k: first[k] for k in ("asOf", "members", "visits", "unique", "visitsFrom")}))
            return
        pair = sys.argv[1:] == ["--pair"]
        with Viewer(reports, pair=pair) as viewer:
            print("이 창을 열어 두세요. 조회 종료를 누르거나 1시간이 지나면 연결이 종료됩니다.", flush=True)
            if pair:
                print(viewer.origin + viewer.entry, flush=True)
            else:
                webbrowser.open(viewer.origin + viewer.entry, new=2)
            while time.monotonic() < viewer.deadline:
                viewer.handle_request()
    finally:
        reports.close()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except Exception:
        print("통계에 연결하지 못했습니다. Vercel CLI 로그인, 프로젝트 연결과 DB 구성을 확인하세요.", file=sys.stderr)
        sys.exit(1)
