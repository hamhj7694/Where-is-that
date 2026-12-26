"""Exercise delayed arrivals and the inbox without access to upstream services."""

from contextlib import closing
import os
from pathlib import Path
import socket
from subprocess import Popen
import sys
import time
from urllib.parse import urlsplit
from urllib.request import urlopen

from playwright.sync_api import sync_playwright


def check(page, origin):
    page.route(
        "**/*",
        lambda route: (
            route.continue_()
            if route.request.url.startswith(origin + "/")
            else route.abort()
        ),
    )
    page.goto(origin + "/lost-found")
    field = page.locator("#search-query")
    field.fill("검정 가죽 지갑")
    field.press("Enter")
    section = page.locator('[data-result-channel="combined"]')
    cards = section.locator(".lost-result-grid a.found-card")
    first = cards.first
    first.wait_for()
    page.locator(".mot-scene--summary").wait_for()
    # Let the initial automatic scroll settle before measuring the reading position.
    page.wait_for_timeout(1800)
    assert cards.count() == 1
    before = first.bounding_box()
    assert before["y"] + before["height"] <= page.viewport_size["height"] + 1
    first.focus()
    link = first.get_attribute("href")
    trigger = section.locator(".search-candidate-inbox__trigger")
    trigger.wait_for(timeout=20000)
    page.locator(".mot-loading-frame").wait_for(state="detached")
    assert cards.count() == 1 and link == first.get_attribute("href")
    delta = first.bounding_box()["y"] - before["y"]
    assert abs(delta) <= 1, f"First card moved by {delta}px"
    trigger.click()
    inbox = page.locator("dialog[open] .search-candidate-inbox__item a.found-card")
    inbox.first.wait_for()
    new_links = inbox.evaluate_all("cards => cards.map(card => card.pathname)")
    assert len(set(new_links)) == len(new_links) == 5
    assert urlsplit(link).path not in new_links, new_links
    page.locator("dialog[open] .search-candidate-inbox__apply").click()
    cards.nth(3).wait_for()
    assert cards.count() == 4
    print(
        f"{page.viewport_size['width']}px, 5 arrivals, 4 previews after apply, drift {delta}px",
        flush=True,
    )


def main():
    project = Path(__file__).resolve().parents[2]
    with closing(socket.socket()) as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    origin = "http://127.0.0.1:" + port
    server = Popen(
        [
            sys.executable,
            str(Path(__file__).with_name("replay_photo_card_arrivals.py")),
            "--port",
            port,
            "--site",
            str(project / "frontend/dist-release"),
        ],
        env={**os.environ, "PYTHON_DOTENV_DISABLED": "1"},
    )
    try:
        deadline = time.monotonic() + 20
        while True:
            try:
                with urlopen(origin + "/", timeout=1):
                    break
            except OSError:
                if time.monotonic() > deadline or server.poll() is not None:
                    raise
                time.sleep(0.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"))
            for width in map(int, os.getenv("WIDTHS", "1440,390,360").split(",")):
                page = browser.new_page(viewport={"width": width, "height": 800})
                check(page, origin)
                page.close()
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)


if __name__ == "__main__":
    main()
