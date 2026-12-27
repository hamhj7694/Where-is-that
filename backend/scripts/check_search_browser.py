"""Offline browser regression. Run in a separate process, without credentials."""

import asyncio
import json
import os
import re
import socket
import sqlite3
import sys
import tempfile
import threading
import time
from collections import Counter
from io import BytesIO
from pathlib import Path

import uvicorn
from fastapi import Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright


def run():
    project = Path(__file__).resolve().parents[2]
    dist = project / "frontend/dist-release"
    if not (dist / "index.html").is_file():
        raise SystemExit("Run npm --prefix frontend run build:release first")
    os.environ["PYTHON_DOTENV_DISABLED"] = "1"
    temp = tempfile.TemporaryDirectory()
    os.environ["GEUGEO_DATA_DIR"] = temp.name
    os.environ["VERCEL"] = "1"
    for key in list(os.environ):
        if (
            key.startswith(
                ("TURSO_", "KAKAO_", "POLICE_", "OPENAI_", "VERCEL_", "GEUGEO_")
            )
            and key != "GEUGEO_DATA_DIR"
        ):
            os.environ.pop(key)

    sys.path.insert(0, str(project / "backend"))
    from app import config, db, local_vision, main, police_api, public_photo_api

    def connect():
        c = sqlite3.connect(str(Path(temp.name) / "test.db"))
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys = ON")
        return c

    db.connect = connect
    db.init_db()
    police_api.configured = lambda: True
    local_vision.clip_available = lambda: False
    app = main.app

    def paths(cards):
        return cards.evaluate_all("cards => cards.map(card => card.pathname)")

    rotation = int(os.getenv("ROTATE_REFERENCE", "0"))
    twins = os.getenv("LOOKALIKES") == "1"
    if rotation not in (0, 90, 180, 270):
        raise SystemExit("ROTATE_REFERENCE must be 0, 90, 180 or 270")

    def picture(i):
        if twins and i in (1, 2):
            return "wallet.jpg"
        return ("wallet" if i == 0 else ("card", "bag", "coast")[i % 3]) + ".jpg"

    count = int(os.getenv("SAMPLE_SIZE", "16"))
    simulate_outage = os.getenv("FAIL_SECOND_THUMBNAIL_BATCH") == "1"
    if simulate_outage and (count != 16 or os.getenv("MODES") != "lostnegative"):
        raise SystemExit("Use MODES=lostnegative and SAMPLE_SIZE=16 for the retry test")
    thumbnail_batches = []
    thumbnail_delay = int(os.getenv("THUMBNAIL_DELAY_MS", "120")) / 1000
    if not 16 <= count <= 500 or not 0 <= thumbnail_delay <= 10:
        raise SystemExit("Use 16–500 photo URLs and 0–10000 ms thumbnail latency")

    def row(i):
        image_url = f"https://www.lost112.go.kr/sample/{i}.jpg" if i < count else None
        key = f"F{i:016}"
        name = ("검은색 가죽 지갑" if i == 0 or i == count else "지갑") + f" 예시{i:03}"
        wrong_kind = mode == "lostnegative" or (twins and i == 2)
        if wrong_kind:
            name = f"검은색 가죽 가방 예시{i:03}"
        return {
            "id": f"police:{key}:1",
            "source": "police",
            "atcId": key,
            "fdSn": "1",
            "name": name,
            "subject": name,
            "category": "가방 > 기타 가방" if wrong_kind else "지갑 > 남성용 지갑",
            "color": "검정" if i in (0, count) or wrong_kind else "빨강",
            "imageUrl": image_url,
            "foundDate": "2026-12-18",
            "foundTime": "13",
            "foundPlace": "서울",
            "storagePlace": "예시 보관소",
            "orgName": "예시 보관소",
            "tel": "",
            "status": "보관중",
            "address": "서울",
            "notes": name,
            "keepType": "",
            "orgId": "",
        }

    def search(keyword, *args, **kwargs):
        items = [] if mode == "lostempty" else [row(i) for i in range(count + 1)]
        return {
            "items": items,
            "query": keyword,
            "total": len(items),
            "periodRows": len(items),
            "hasMore": False,
            "sources": ["police"],
            "errors": [],
            "contextItems": items,
            "photoItems": items[:-1],
        }

    def browse(keyword, *args, **kwargs):
        data = search(keyword)
        return {
            **data,
            "scanned": len(data["items"]),
            "allItems": data["items"],
            "photoPriority": [],
        }

    police_api.search_in_period = police_api.search_all = search
    police_api.browse_all = browse

    # Unrelated synthetic swatches exercise distinct inputs without fetching public photos.
    distinct = os.getenv("DISTINCT_PHOTOS") == "1"
    fixtures = {}
    if distinct:
        for index in range(1, count):
            image = Image.new("RGB", (192, 192), (164, 72, 50))
            draw = ImageDraw.Draw(image)
            for bit in range(9):
                if index & (1 << bit):
                    x, y = (bit % 3) * 64, (bit // 3) * 64
                    draw.rectangle((x, y, x + 47, y + 47), fill=(231, 212, 119))
            encoded = BytesIO()
            image.save(encoded, "JPEG")
            fixtures[index] = encoded.getvalue()

    def photo(url):
        time.sleep(0.025)
        index = int(Path(url).stem)
        if index in fixtures:
            return fixtures[index]
        return (dist / "images" / picture(index)).read_bytes()

    public_photo_api._download_public_bytes = photo
    calls = Counter()
    leaks = []

    @app.middleware("http")
    async def control(request: Request, call_next):
        path = request.url.path
        if path.startswith("/api/"):
            raw = await request.body()
            if b"data:image/" in raw or b"wallet.jpg" in raw:
                leaks.append(True)
                return JSONResponse({}, status_code=400)
            calls[re.sub(r"(?<=jobs/)[a-f0-9]{32}", "id", path)] += 1
            if simulate_outage and path.endswith("/local-thumbnails"):
                thumbnail_batches.append(set(json.loads(raw)["urls"]))
                if len(thumbnail_batches) == 2:
                    return JSONResponse({}, status_code=503)
            await asyncio.sleep(
                thumbnail_delay if path.endswith("/local-thumbnails") else 0.12
            )
            if not path.startswith(
                (
                    "/api/ai/search/rank-context-local",
                    "/api/ai/search/prepare-local",
                    "/api/ai/vision/match-public-local",
                    "/api/lostfound/search",
                    "/api/lostfound/browse/jobs",
                    "/api/lostfound/photos/local-thumbnails",
                    "/api/lostfound/reference-categories",
                )
            ):
                if re.match(r"/api/lostfound/police/F\d+/1", path):
                    return JSONResponse(row(int(path.split("/")[-2][1:])))
                return JSONResponse({}, status_code=401 if "/auth/" in path else 404)
        return await call_next(request)

    for directory in ["local-models", "assets", "images", "fonts", "brand"]:
        if (dist / directory).exists():
            app.mount("/" + directory, StaticFiles(directory=dist / directory))

    @app.get("/{path:path}")
    def spa(path: str):
        return FileResponse(dist / "index.html")

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    origin = "http://127.0.0.1:" + str(sock.getsockname()[1])
    config.ALLOWED_ORIGINS.append(origin)
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", access_log=False))
    threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True).start()
    deadline = time.monotonic() + 15
    while not server.started:
        if time.monotonic() > deadline:
            raise RuntimeError("Loopback test server failed to start")
        time.sleep(0.01)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                executable_path=os.environ.get("CHROMIUM"),
            )
            for width in map(int, os.getenv("WIDTHS", "1440").split(",")):
                context = browser.new_context(
                    viewport={"width": width, "height": 900 if width > 400 else 800},
                    locale="ko-KR",
                )

                context.add_init_script("""
                    window.workerCounts = {image: 0, text: 0}
                    const post = Worker.prototype.postMessage
                    Worker.prototype.postMessage = function(message, ...options) {
                      if (message?.kind === 'image' || message?.kind === 'text') {
                        workerCounts[message.kind]++
                      }
                      return post.call(this, message, ...options)
                    }
                """)

                def route(r):
                    if r.request.url.startswith(origin + "/"):
                        r.continue_()
                    elif r.request.url.startswith("https://www.lost112.go.kr/sample/"):
                        index = int(Path(r.request.url).stem)
                        if index in fixtures:
                            r.fulfill(body=fixtures[index], content_type="image/jpeg")
                            return
                        r.fulfill(
                            path=dist
                            / "images"
                            / picture(int(Path(r.request.url).stem))
                        )
                    else:
                        r.abort()

                context.route("**/*", route)
                for mode in os.getenv(
                    "MODES", "lost,basic,ai,lostphoto,lostmixed"
                ).split(","):
                    page = context.new_page()
                    page.set_default_timeout(12000)
                    errors = []
                    page.on(
                        "pageerror",
                        lambda e, current=errors: current.append(type(e).__name__),
                    )
                    page.goto(
                        origin
                        + (
                            "/lost-found"
                            if mode.startswith("lost")
                            else "/direct-search"
                        )
                    )
                    field = page.locator(
                        "#search-query"
                        if mode.startswith("lost")
                        else "#direct-keyword"
                    )
                    field.wait_for()
                    page.wait_for_timeout(550)
                    if mode == "basic":
                        page.locator(".direct-search__modes label").last.click()
                    if mode in ("lostphoto", "lostmixed", "lostnegative"):
                        page.locator(".attachment-button").click()
                        upload = page.locator("dialog input[type=file]").first
                        source = dist / "images/wallet.jpg"
                        if rotation:
                            encoded = BytesIO()
                            with Image.open(source) as image:
                                image.rotate(rotation, expand=True).save(
                                    encoded, "JPEG"
                                )
                            upload.set_input_files(
                                {
                                    "name": "wallet.jpg",
                                    "mimeType": "image/jpeg",
                                    "buffer": encoded.getvalue(),
                                }
                            )
                        else:
                            upload.set_input_files(str(source))
                        page.get_by_role(
                            "button", name="참고 사진 사용", exact=True
                        ).click()
                        page.wait_for_timeout(400)
                    if mode != "lostphoto":
                        field.fill("검은색 가죽 지갑")
                    calls.clear()
                    thumbnail_batches.clear()
                    page.evaluate("""() => {
                      window.m={}; let t
                      function frame(){
                        const mark=k=>{if(!m[k])m[k]=Math.round(performance.now()-t)}
                        const cards = [...document.querySelectorAll('a.found-card, a.context-card')].filter(c=>c.getClientRects().length&&!c.closest('dialog,details'))
                        if (cards.length && cards.some(c=>c.getBoundingClientRect().top<innerHeight && c.getBoundingClientRect().bottom>0))mark('visible')
                        for (const card of cards) {
                          const key=card.closest('[data-result-channel]')?.dataset.resultChannel || 'direct'
                          mark(key)
                          if (card.pathname.includes('F0000000000000000')) mark('hit_'+key)
                        }
                        const coverage=document.querySelector('.lost-photo-coverage')?.innerText||''
                        if (/비교 완료 [1-9]/.test(coverage))mark('firstPhoto')
                        if (m.firstPhoto&&/미완료 0장/.test(coverage))mark('allPhotos')
                        const frameHeight=document.querySelector('[data-search-motion]')?.getBoundingClientRect().height
                        if(m.visible&&frameHeight && frameHeight<100)m.folded=true
                        if(m.folded&&frameHeight>160)m.reopened=true
                        requestAnimationFrame(frame)
                      }
                      document.addEventListener('submit',()=>{window.m={};t=performance.now();requestAnimationFrame(frame)},{once:true,capture:true})
                    }""")
                    lost = mode.startswith("lost")
                    if lost:
                        with page.expect_response(
                            origin + "/api/lostfound/search"
                        ) as event:
                            field.press("Enter")
                        payload = event.value.json()
                        if mode == "lostempty":
                            assert not payload["items"] and not payload["photoItems"]
                            for channel in ("combined", "context", "image"):
                                section = page.locator(
                                    f'[data-result-channel="{channel}"]'
                                )
                                section.get_by_text(
                                    "조건에 맞는 후보가 없어요", exact=True
                                ).wait_for()
                            page.locator(".mot-loading-frame").wait_for(
                                state="detached"
                            )
                            print(
                                f"{width}px, empty response, 3 empty channels",
                                flush=True,
                            )
                            assert not page.locator(
                                "a.found-card, a.context-card"
                            ).count()
                            assert (
                                calls["/api/lostfound/search"] == 1
                                and not calls["/api/lostfound/photos/local-thumbnails"]
                            )
                            assert not errors and not leaks
                            page.close()
                            continue
                        for key in ("items", "contextItems", "photoItems"):
                            if mode == "lostnegative":
                                assert all(
                                    "가방" in item["name"] for item in payload[key]
                                )
                            else:
                                assert row(0)["id"] in {
                                    item["id"] for item in payload[key]
                                }, ("Expected fixture missing from the API", key)
                    else:
                        field.press("Enter")
                    page.wait_for_function(
                        "m=>window.m?.[m]",
                        arg="allPhotos" if lost else "hit_direct",
                        timeout=max(90000, count * 1600),
                    )
                    page.wait_for_timeout(900)
                    times = page.evaluate("window.m")
                    if mode == "lostnegative":
                        section = page.locator('[data-result-channel="combined"]')
                        images = page.locator('[data-result-channel="image"]')
                        if simulate_outage:
                            coverage = images.locator(".lost-photo-coverage").first
                            assert "비교 완료 8장 · 미완료 0장 · 확인 실패 8장" in coverage.inner_text()
                            disclosure = page.locator("details").filter(
                                has_text="비교하지 못한 사진 8장"
                            )
                            disclosure.locator("summary").click()
                            reason = disclosure.inner_text()
                            assert "제공 서버 오류 8장" in reason, reason
                            retry = page.get_by_role("button", name="사진만 다시 비교")
                            retry.click()
                            coverage.filter(
                                has_text="비교 완료 16장 · 미완료 0장 · 확인 실패 0장"
                            ).wait_for(timeout=90000)
                            assert len(thumbnail_batches) == 3
                            first, failed, retried = thumbnail_batches
                            assert len(first) == len(failed) == 8
                            assert first.isdisjoint(failed) and retried == failed
                            assert not retry.count() and not disclosure.count()
                            print("HTTP 503: retried only the 8 failed photos", flush=True)
                        assert "조건에 맞는 후보가 없어요" in section.inner_text()
                        assert not section.locator("a.found-card:visible").count()
                        assert f"비교 완료 {count}장" in images.inner_text()
                        assert "확인 실패 0장" in images.inner_text()
                        assert "사진 유사 · 등록 설명과 차이" in images.inner_text()
                        assert not errors and not leaks
                        print(
                            f"{width}px, no correct object in {count} photos, no combined recommendations, image disagreement labeled",
                            flush=True,
                        )
                        page.close()
                        continue
                    assert (
                        not leaks
                        and not errors
                        and not times.get("reopened")
                        and times.get("visible")
                    )
                    assert not page.evaluate(
                        "document.documentElement.scrollWidth > innerWidth"
                    )
                    report = {
                        "width": width,
                        "mode": mode,
                        "times": times,
                        "apiCalls": sum(calls.values()),
                    }
                    if lost:
                        report["inputs"] = "distinct" if distinct else "repeated"
                        report["workerCalls"] = page.evaluate("window.workerCounts")
                        report["collected"] = len(payload["items"])
                        coverage = page.locator(
                            ".lost-photo-coverage"
                        ).first.inner_text()
                        assert all(
                            label in coverage
                            for label in [
                                f"비교 완료 {count}장",
                                "미완료 0장",
                                "확인 실패 0장",
                                "사진 없음 1건",
                            ]
                        ), coverage
                        assert not calls["/api/ai/vision/match-public-local"], (
                            "Unexpected server model probe"
                        )
                        report["thumbnailCalls"] = calls[
                            "/api/lostfound/photos/local-thumbnails"
                        ]
                        if mode == "lost":
                            assert report["thumbnailCalls"] == 1 + (count + 7) // 8
                            assert report["workerCalls"] == {
                                "text": 1,
                                "image": count if distinct else 4,
                            }, report
                        report["rotation"] = rotation
                        report["previewRank"] = {}
                        report["fixtureRanks"] = {}
                        for channel in ["combined", "context", "image"]:
                            section = page.locator(f'[data-result-channel="{channel}"]')
                            cards = section.locator(
                                ".lost-result-grid a.found-card:visible, .lost-result-grid a.context-card:visible"
                            )
                            labels = paths(cards)
                            report["fixtureRanks"][channel] = {
                                str(i): next(
                                    (
                                        index + 1
                                        for index, path in enumerate(labels)
                                        if f"F{i:016}" in path
                                    ),
                                    None,
                                )
                                for i in (0, 1, 2, count)
                            }
                            if twins and mode == "lostmixed":
                                ranks = report["fixtureRanks"][channel]
                                assert ranks["0"] == 1, ranks
                                if channel == "combined":
                                    assert (
                                        ranks[str(count)] == 2 and ranks["2"] is None
                                    ), ranks
                                    if ranks["1"]:
                                        assert (
                                            "등록 색상이 달라요"
                                            in cards.nth(ranks["1"] - 1).inner_text()
                                        ), ranks
                                if channel == "image":
                                    for key in ("1", "2"):
                                        assert (
                                            ranks[key]
                                            and "사진 유사 · 등록 설명과 차이"
                                            in cards.nth(ranks[key] - 1).inner_text()
                                        ), ranks
                            rank = next(
                                (
                                    i + 1
                                    for i, label in enumerate(labels)
                                    if "F0000000000000000" in label
                                ),
                                None,
                            )
                            report["previewRank"][channel] = rank
                            assert rank and rank <= 4, (
                                channel,
                                "missing expected preview",
                            )
                        if mode == "lostmixed":
                            assert report["previewRank"]["combined"] == 1, report
                        image_section = page.locator('[data-result-channel="image"]')
                        assert "등록 정보" in image_section.inner_text()
                        page.get_by_role("link", name="추천 후보 더보기").click()
                        grid = page.locator(
                            '[data-result-channel="combined"] .lost-result-grid a.found-card'
                        )
                        grid.nth(11).wait_for()
                        assert grid.count() == 12, grid.count()
                        first_five = paths(grid)[:5]
                        assert len(set(first_five)) == 5
                        report["topFiveRank"] = next(
                            (
                                i + 1
                                for i, path in enumerate(first_five)
                                if "F0000000000000000" in path
                            ),
                            None,
                        )
                        assert report["topFiveRank"], (
                            "Expected preview fell out of the expanded top five"
                        )
                        if mode == "lostmixed":
                            assert report["topFiveRank"] == 1, report
                            if twins:
                                assert f"F{count:016}" in first_five[1], first_five
                                assert all(
                                    "F0000000000000002" not in path
                                    for path in paths(grid)
                                )
                        grid.first.click()
                        page.wait_for_url("**/lost-found/item/**")
                        page.go_back()
                        grid.nth(11).wait_for()
                        assert first_five == paths(grid)[:5], (
                            "Candidate order changed on return"
                        )
                        grid.first.get_by_text("읽음", exact=True).first.wait_for(
                            state="attached"
                        )
                        assert calls["/api/lostfound/search"] == 1
                        report["detailReturn"] = True
                    else:
                        assert calls["/api/lostfound/browse/jobs/id"] == 0, (
                            "Unexpected completed-job read"
                        )
                    assert not errors and not leaks
                    print(json.dumps(report), flush=True)
                    page.close()
                context.close()
            browser.close()
    finally:
        server.should_exit = True


if __name__ == "__main__":
    run()
