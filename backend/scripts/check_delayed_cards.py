"""Exercise delayed arrivals and the inbox without access to upstream services."""

import os
import socket
import sys
import time
from contextlib import closing
from pathlib import Path
from subprocess import Popen
from urllib.parse import urlsplit
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright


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
    assert trigger.get_attribute("aria-label") == "새 후보 5건 · 추천 후보"
    trigger.click()
    page.keyboard.press("Escape")
    page.locator("dialog[open]").wait_for(state="detached")
    assert trigger.evaluate("button => button === document.activeElement")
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


def check_progress(page, origin):
    """Control response order, including a late page and one retryable failure."""
    held = []
    searches = []

    def hold(route):
        held.append(route)

    # Include a permanent failure alongside the retryable one at the CI width.
    oversized = page.viewport_size["width"] == 390

    def release_one(fail=False):
        route = held.pop(0)
        ids = [row["id"] for row in route.request.post_data_json["candidates"]]
        failures = {ids[0]: "download"} if fail else {}
        if fail and oversized:
            failures[ids[1]] = "size"
        route.fulfill(
            json={
                "source": "vision-model",
                "results": [
                    {"id": key, "basis": "photo", "imageSimilarity": 88}
                    for key in ids
                    if key not in failures
                ],
                "failures": failures,
            }
        )
        return ids

    def wait_for_held(count):
        deadline = time.monotonic() + 10
        while len(held) < count and time.monotonic() < deadline:
            page.wait_for_timeout(50)
        assert len(held) == count, (
            len(held),
            count,
            page.locator("body").inner_text()[:500],
        )

    page.route(
        "**/*",
        lambda route: (
            route.continue_()
            if route.request.url.startswith(origin + "/")
            else route.abort()
        ),
    )
    page.route("**/api/auth/me", hold)
    page.route("**/api/ai/vision/match-public-local", hold)
    page.on(
        "request",
        lambda req: (
            searches.append(1) if req.url.endswith("/api/lostfound/search") else None
        ),
    )
    page.goto(origin + "/lost-found")
    field = page.locator("#search-query")
    field.wait_for()
    wait_for_held(1)
    assert field.is_disabled() and "준비" in field.get_attribute("placeholder")
    held.pop().continue_()
    field.fill("검정 가죽 지갑")
    field.press("Enter")
    wait_for_held(1)
    coverage = page.locator(".lost-photo-coverage").first
    coverage.filter(has_text="사진 6장").wait_for(timeout=20000)
    summary = page.locator(".mot-summary__count")
    summary.filter(has_text="0 / 6장").wait_for(timeout=4000)
    assert summary.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    page.get_by_role("button", name="추가 검색 중").click()
    progress = (
        page.locator(".mot-progress__row").filter(has_text="공개 사진 비교").first
    )
    assert (
        "진행 중 1장" in progress.inner_text() and "대기 5장" in progress.inner_text()
    )
    first = release_one()
    assert len(first) == 1
    wait_for_held(1)
    coverage.filter(has_text="비교 완료 1장").wait_for()
    page.get_by_role("button", name="대기 중단").click()
    resume = page.get_by_role("button", name="수집한 사진 이어서 비교")
    resume.wait_for()
    held.pop().abort()
    resume.click()
    wait_for_held(1)
    summary.filter(has_text="1 / 6장").wait_for(timeout=5000)
    remaining = release_one(fail=True)
    assert len(set(first + remaining)) == 6 and len(remaining) == 5
    done = 5 - int(oversized)
    failed = 1 + int(oversized)
    coverage.filter(
        has_text=f"비교 완료 {done}장 · 미완료 0장 · 확인 실패 {failed}장"
    ).wait_for()
    drawer = page.locator("details.lost-photo-review").filter(
        has_text="사진을 비교하지 못한 기록"
    )
    drawer.locator("summary").click()
    drawer.get_by_text("다운로드 실패 · 등록 설명 기준").first.wait_for()
    if oversized:
        drawer.get_by_text("용량 초과 · 등록 설명 기준").first.wait_for()
    drawer.locator("summary").click()
    page.get_by_role("button", name="사진만 다시 비교").click()
    wait_for_held(1)
    coverage.filter(
        has_text=f"비교 완료 {done}장 · 미완료 1장 · 확인 실패 {failed - 1}장"
    ).wait_for()
    assert release_one() == remaining[:1]
    coverage.filter(
        has_text=f"비교 완료 {done + 1}장 · 미완료 0장 · 확인 실패 {failed - 1}장"
    ).wait_for()
    assert page.get_by_role("button", name="사진만 다시 비교").count() == 0
    if oversized:
        page.locator("summary").filter(has_text="이유 보기").click()
        page.get_by_text("용량이 큰 공개 사진은", exact=False).wait_for()
    assert len(searches) == 2, "Unexpected duplicate list request"
    assert not page.evaluate("document.documentElement.scrollWidth > innerWidth")
    print(
        f"{page.viewport_size['width']}px, 1→6 photos, resumed 5, retried 1, completed {done + 1}, oversized {failed - 1}",
        flush=True,
    )


def check_many(page, origin):
    """Add 721 local arrivals after focus, with one distinct storage place."""
    pending = []
    requests = []

    def search(route):
        requests.append(1)
        if len(requests) == 1:
            route.continue_()
        else:
            pending.append(route)

    page.route(
        "**/*",
        lambda route: (
            route.continue_()
            if route.request.url.startswith(origin + "/")
            else route.abort()
        ),
    )
    page.route("**/api/lostfound/search", search)
    page.goto(origin + "/lost-found")
    field = page.locator("#search-query")
    field.fill("검정 가죽 지갑")
    field.press("Enter")
    section = page.locator('[data-result-channel="combined"]')
    section.locator("a.found-card").first.focus()
    deadline = time.monotonic() + 8
    while not pending and time.monotonic() < deadline:
        page.wait_for_timeout(30)
    assert pending
    rows = [
        {
            "id": f"police:QA{i}:1",
            "source": "police",
            "atcId": f"QA{i}",
            "fdSn": "1",
            "name": f"검정 가죽 지갑 시험{i}",
            "subject": "검정 지갑",
            "notes": "검정 가죽 재질",
            "category": "지갑 > 기타 지갑",
            "color": "블랙(검정)",
            "foundDate": "2026-12-05",
            "storagePlace": "은하보관소" if i == 721 else "예시보관소",
            "imageUrl": None,
            "foundTime": "",
            "foundPlace": "",
            "orgName": "",
            "tel": "",
            "status": "",
            "address": "",
            "mapUrl": None,
            "lat": None,
            "lng": None,
            "matchScore": 92,
            "matchTier": 1,
            "searchContextScore": 90,
        }
        for i in range(2, 723)
    ]
    pending.pop().fulfill(
        json={
            "items": rows,
            "contextItems": rows,
            "photoItems": rows,
            "sources": ["police"],
            "errors": [],
            "apiKeywords": [],
            "referenceTextItems": [],
            "total": 722,
            "periodRows": 721,
            "matched": 721,
            "hasMore": False,
            "query": "검정 가죽 지갑",
        }
    )
    trigger = section.locator(".search-candidate-inbox__trigger")
    trigger.filter(has_text="721건").click(timeout=12000)
    dialog = page.locator("dialog[open]")
    pages = dialog.locator(".search-candidate-inbox__pages")
    cards = dialog.locator(".search-candidate-inbox__item")
    expect(cards).to_have_count(24)
    links = cards.locator("a.found-card")
    first_page = set(links.evaluate_all("links => links.map(link => link.pathname)"))
    assert len(first_page) == 24
    jump = pages.get_by_role("spinbutton")
    print(
        f"{page.viewport_size['width']}px, 721 arrivals, 31 pages, jump fields {jump.count()}, filters {dialog.get_by_role('searchbox').count()}",
        flush=True,
    )
    jump.fill("31")
    jump.press("Enter")
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("시험722")
    query = dialog.get_by_role("searchbox")
    query.fill("  은하   지갑  ")
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("시험721")
    assert "722위" in cards.first.inner_text() or "721위" in cards.first.inner_text()
    query.fill("존재하지않는품목")
    dialog.get_by_text("조건에 맞는 후보가 없어요.", exact=True).wait_for()
    query.fill("")
    expect(cards).to_have_count(24)
    expect(jump).to_have_value("1")
    assert (
        set(links.evaluate_all("links => links.map(link => link.pathname)"))
        == first_page
    )
    pages.get_by_role("button", name="다음").click()
    # The controlled jump field syncs in a React effect after the cards change.
    expect(jump).to_have_value("2")
    expect(links).to_have_count(24)
    second_page = set(links.evaluate_all("links => links.map(link => link.pathname)"))
    assert len(second_page) == 24 and first_page.isdisjoint(second_page)
    dialog.get_by_role("button", name="최신 순위 722").click()
    expect(jump).to_have_value("1")
    assert dialog.evaluate(
        "el => [el,...el.querySelectorAll('.modal__body,.search-candidate-inbox__footer,.search-candidate-inbox__pages')].every(x => x.scrollWidth <= x.clientWidth + 1)"
    )
    query.fill("은하")
    dialog.get_by_role("button", name="검색 결과 반영하기").click()
    section.locator("a.found-card").nth(3).wait_for()
    expect(trigger).to_be_focused()
    assert len(requests) == 2
    print("Jump, local filter, rank, reset, full apply and focus passed", flush=True)


def check_detail(page, origin):
    """Hold the record and map separately. No external services, no real contacts."""
    held = []
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route(
        "**/*",
        lambda route: (
            route.continue_()
            if route.request.url.startswith(origin + "/")
            else route.abort()
        ),
    )
    page.route("**/api/lostfound/police/QA1/1*", lambda route: held.append(route))

    def receive():
        deadline = time.monotonic() + 5
        while not held and time.monotonic() < deadline:
            page.wait_for_timeout(15)
        assert held
        return held.pop(0)

    page.goto(origin + "/lost-found")
    field = page.locator("#search-query")
    field.fill("검정 가죽 지갑")
    field.press("Enter")
    link = page.locator('[data-result-channel="combined"] a.found-card').first
    link.wait_for()
    original = link.locator("h3").inner_text()
    photo = link.locator("img").get_attribute("src")
    record = {
        "id": "police:QA1:1",
        "atcId": "QA1",
        "fdSn": "1",
        "source": "police",
        "name": "최신 지갑 이름",
        "category": "지갑",
        "foundDate": "2026-12-05",
        "tel": "000-0000-0000",
        "storagePlace": "시험 보관소",
        "imageUrl": photo,
        "locationPending": True,
    }
    start = time.monotonic()
    link.click()
    first = receive()
    page.locator(".lost-detail-page").wait_for()
    heading = page.locator("main h1")
    print(
        f"{page.viewport_size['width']}px pending title {heading.inner_text()}, photos {page.locator('.detail-photo img').count()}",
        flush=True,
    )
    assert heading.inner_text() == original
    page.wait_for_function(
        "()=>document.querySelector('.detail-photo img')?.naturalWidth > 0"
    )
    early = round(1000 * (time.monotonic() - start))
    assert not page.locator('a[href^="tel:"]').count()
    assert first.request.url.endswith("?location=defer")
    page.wait_for_timeout(1100)
    first.fulfill(json=record)
    second = receive()
    assert second.request.url.endswith("?location=cached")
    page.get_by_role("heading", name="시험 보관소").wait_for()
    assert page.locator('a[href^="tel:"]').count() == 1
    assert heading.inner_text() == record["name"]
    assert "보관기관 위치를 확인하고 있어요" in page.locator("main").inner_text()
    assert not page.locator('a[href*="map.kakao"]').count()
    contacts = round(1000 * (time.monotonic() - start))
    page.wait_for_timeout(1150)
    second.fulfill(status=503, json={"message": "위치 조회 실패"})
    page.get_by_role("button", name="위치 다시 확인").click()
    retry = receive()
    assert retry.request.url == second.request.url
    assert heading.inner_text() == record["name"]
    retry.fulfill(
        json={
            **record,
            "locationPending": False,
            "address": "시험 보관소 주소",
            "lat": 37.5,
            "lng": 127.0,
            "mapUrl": "https://map.kakao.com/link/map/fixture",
        }
    )
    page.get_by_text("카카오맵에서 보기", exact=True).wait_for()
    print(
        f"Preview {early} ms, contacts {contacts} ms, map after retry {round(1000 * (time.monotonic() - start))} ms",
        flush=True,
    )
    page.go_back()
    link.get_by_text("읽음", exact=True).wait_for()
    link.click()
    receive().fulfill(status=404, json={"message": "공개 기록이 만료됐어요"})
    page.get_by_text("공개 기록이 만료됐어요", exact=True).wait_for()
    assert not page.locator(".detail-photo img").count()
    assert original not in page.locator("main").inner_text()
    page.reload()
    direct = receive()
    assert heading.inner_text() == "후보 상세"
    direct.fulfill(json={**record, "imageUrl": None, "locationPending": False})
    page.get_by_role("heading", name="시험 보관소").wait_for()
    assert not held and not errors
    print(
        "Map failure, retry, read marker, expired record and direct link passed",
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
                page.set_default_timeout(10000)
                if not os.getenv("INBOX_ONLY"):
                    check_detail(page, origin)
                    page.close()
                    if os.getenv("DETAIL_ONLY"):
                        continue
                    page = browser.new_page(viewport={"width": width, "height": 800})
                    page.set_default_timeout(10000)
                check_many(page, origin)
                page.close()
                if os.getenv("INBOX_ONLY"):
                    continue
                page = browser.new_page(viewport={"width": width, "height": 800})
                page.set_default_timeout(10000)
                check_progress(page, origin)
                page.close()
                page = browser.new_page(viewport={"width": width, "height": 800})
                check(page, origin)
                page.close()
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)


if __name__ == "__main__":
    main()
