"""Anonymous, write-only intake. Reports are read through operator DB access."""
import json
import time
from contextlib import closing
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, UUID4

from . import db

router = APIRouter(prefix="/api/bug-reports", tags=["Feedback"])
Screen = Literal["home", "lost-found", "lost-results", "item", "gallery", "gallery-results",
                 "direct-search", "history", "valuables", "settings", "account", "auth", "privacy", "other"]
Action = Literal["page", "text-search", "photo-search", "mixed-search", "basic-search", "ai-search",
                 "loading", "results", "photo-comparison", "partial", "error", "stopped", "runtime-error"]
Count = Annotated[int, Field(strict=True, ge=0, le=1_000_000)]


class DiagnosticEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    screen: Screen
    action: Action
    secondsAgo: Annotated[int, Field(strict=True, ge=0, le=900)]
    compared: Count | None = None
    failed: Count | None = None


class BugReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    requestId: UUID4
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    events: list[DiagnosticEvent] = Field(max_length=30)


@router.post("", status_code=201)
def submit_report(report: BugReport, response: Response):
    receipt = str(report.requestId)
    events = json.dumps([e.model_dump(exclude_none=True) for e in report.events], separators=(",", ":"))
    now = int(time.time())
    with closing(db.connect()) as connection, connection:
        connection.execute(
            """INSERT INTO bug_reports (id, created_at, description, events_json)
               SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM bug_reports WHERE created_at > ?) < 60
               ON CONFLICT(id) DO NOTHING""",
            (receipt, now, report.description, events, now - 60),
        )
        row = connection.execute("SELECT description, events_json FROM bug_reports WHERE id = ?", (receipt,)).fetchone()
        if row is None:
            raise HTTPException(429, "신고가 몰리고 있어요. 잠시 뒤 다시 보내 주세요.", headers={"Retry-After": "60"})
        if row["description"] != report.description or row["events_json"] != events:
            raise HTTPException(409, "이미 사용한 접수번호예요. 신고 창을 다시 열어 주세요.")
    response.headers["Cache-Control"] = "no-store"
    return {"receipt": receipt}
