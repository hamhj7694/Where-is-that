from contextlib import contextmanager
from http.client import HTTPConnection
from threading import Thread

from scripts.owner_stats import PANEL, Viewer


class Counts:
    def read(self):
        return b'{"members":0}'


@contextmanager
def viewer(**kwargs):
    with Viewer(Counts(), **kwargs) as server:
        thread = Thread(target=server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join(timeout=2)


def request(server, path, *, method="GET", **headers):
    connection = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
    try:
        connection.request(method, path, headers=headers)
        response = connection.getresponse()
        return response.status, response.headers, response.read()
    finally:
        connection.close()


direct = {"Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}


def test_viewer_only_allows_the_launching_browser_until_logout():
    with viewer() as server:
        entry = server.entry
        assert server.server_address[0] == "127.0.0.1"
        assert request(server, "/owner", **direct)[0] == 404
        assert request(server, entry, Host="other.example", **direct)[0] == 404
        assert request(server, entry, Referer="https://other.example", **direct)[0] == 404
        status, headers, _ = request(server, entry, **direct)
        assert status == 303 and headers["Location"] == "/owner"
        assert request(server, entry, **direct)[0] == 404
        cookie = headers["Set-Cookie"]
        assert "HttpOnly" in cookie and "SameSite=Strict" in cookie and "Path=/owner" in cookie
        signed = {"Cookie": cookie.split(";")[0], "Sec-Fetch-Site": "same-origin"}
        status, headers, html = request(server, "/owner", **signed)
        assert status == 200 and b"__NONCE__" not in html and b"data-expires=" in html
        assert b"TURSO" not in html and b"/owner/fonts/" in html
        assert "no-store" in headers["Cache-Control"]
        assert "frame-ancestors 'none'" in headers["Content-Security-Policy"]
        assert request(server, PANEL + "/data", **direct)[0] == 404
        assert request(server, PANEL + "/data", **{**signed, "Sec-Fetch-Site": "cross-site"})[0] == 404
        assert request(server, PANEL + "/data", **signed)[2] == Counts().read()
        assert request(server, PANEL + "/logout", method="POST", **signed)[0] == 404
        assert request(server, PANEL + "/logout", method="POST", Origin=server.origin, **signed)[0] == 204
        assert request(server, PANEL + "/data", **signed)[0] == 404


def test_pairing_rejects_a_mismatched_number(monkeypatch):
    monkeypatch.setattr("builtins.input", lambda prompt: "invalid")
    with viewer(pair=True) as server:
        _, headers, _ = request(server, server.entry, **direct)
        cookie = headers["Set-Cookie"].split(";")[0]
        assert request(server, "/owner", Cookie=cookie, **direct)[0] == 404
        assert not server.approved
