"""Read a selected reference in memory with the installed Windows Korean recognizer."""

import json
import os
from functools import lru_cache
from pathlib import Path
from subprocess import run, TimeoutExpired
import subprocess
from threading import Lock

from .ai_pipeline import AiPipelineError

_OCR_SLOT = Lock()


@lru_cache(maxsize=1)
def _script() -> str:
    return Path(__file__).with_suffix(".ps1").read_text(encoding="utf-8")


def read_reference_lines(data_url: str) -> list[str]:
    error = "이 기기의 한국어 글자 읽기를 사용할 수 없어요."
    if os.name != "nt":
        raise AiPipelineError(503, "reference_ocr_unavailable", error)
    if not _OCR_SLOT.acquire(blocking=False):
        raise AiPipelineError(429, "reference_ocr_busy", "사진 속 글자를 읽는 중이에요. 잠시 뒤 다시 시도해 주세요.")
    try:
        # Only the fixed program is passed as a command. The image is input over stdin.
        powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        completed = run(
            [str(powershell), "-NoProfile", "-NonInteractive", "-Command", _script()],
            input=data_url.partition(",")[2], text=True, encoding="utf-8",
            capture_output=True, timeout=8, creationflags=subprocess.CREATE_NO_WINDOW, check=False,
        )
        if completed.returncode:
            raise AiPipelineError(503, "reference_ocr_unavailable", error)
        lines = json.loads(completed.stdout)["lines"]
        if not isinstance(lines, list) or not all(isinstance(line, str) for line in lines):
            raise ValueError("Invalid OCR response")
        return lines[:12]
    except (OSError, KeyError, ValueError, TimeoutExpired):
        raise AiPipelineError(503, "reference_ocr_unavailable", error) from None
    finally:
        _OCR_SLOT.release()
