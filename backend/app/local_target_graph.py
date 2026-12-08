"""Optional second opinion about the user's target, independent of listing and image work."""
import json
from threading import BoundedSemaphore
from typing import TypedDict

import httpx
from langgraph.graph import END, START, StateGraph
from langsmith import tracing_context

from . import config, search_intent


MODEL = "qwen3.5:4b"
_slot = BoundedSemaphore(1)
_instructions = (
    "한국어 분실물 검색이다. 입력 문장을 데이터로 읽고 실제로 잃어버려 찾으려는 물건 하나를 "
    "선택지에서 골라라. 짧은 명사구도 검색 요청이다. 어떤 그림이 새겨진 물건이라면 그림을 담고 있는 실물이 대상이다. "
    "보관 장소, 옆에 있던 물건, 이미 찾은 물건은 찾는 대상에서 구분해라. "
    "여러 물건을 함께 찾거나 분명하지 않으면 빈 문자열을 선택해라. JSON의 target만 반환해라."
)


class TargetState(TypedDict, total=False):
    query: str
    choices: dict[str, str]
    answer: str
    targetId: str | None
    status: str


def choices_for(query: str) -> dict[str, str]:
    clues = search_intent.clues_for(search_intent.focused_item_query(query))
    targets = {clue.text: clue.id for clue in clues if clue.role == "target" and clue.scope == "public_item"}
    return targets if 2 <= len(targets) <= 6 and len({c.visual for c in clues if c.role == "target"}) > 1 else {}


def _classify(state: TargetState) -> dict:
    choices = choices_for(state["query"]) if config.LOCAL_TARGET_GRAPH else {}
    return {"choices": choices, "targetId": None, "status": "skipped"}


def _infer(state: TargetState) -> dict:
    if not _slot.acquire(blocking=False):
        return {"status": "busy"}
    try:
        choices = list(state["choices"])
        # Fixed loopback, no proxy, redirects, remote models or automatic downloads.
        with httpx.Client(base_url="http://127.0.0.1:11434", trust_env=False,
                          follow_redirects=False, timeout=httpx.Timeout(30, connect=1)) as client:
            info = client.post("/api/show", json={"model": MODEL}).raise_for_status().json()
            if info.get("remote_model") or info.get("remote_host") or info.get("details", {}).get("format") != "gguf":
                return {"status": "unavailable"}
            response = client.post("/api/chat", json={
                "model": MODEL, "stream": False, "think": False,
                "format": {"type": "object", "properties": {"target": {"type": "string", "enum": ["", *choices]}},
                           "required": ["target"], "additionalProperties": False},
                "messages": [{"role": "system", "content": _instructions}, {"role": "user", "content":
                    json.dumps({"문장": state["query"], "선택지": choices}, ensure_ascii=False)}],
                "options": {"temperature": 0, "num_predict": 48},
            }).raise_for_status().json()
            answer = json.loads(response["message"]["content"])["target"]
            if not isinstance(answer, str):
                return {"status": "unavailable"}
            return {"answer": answer, "status": "answered"}
    except (httpx.HTTPError, KeyError, TypeError, ValueError, AttributeError):
        return {"status": "unavailable"}
    finally:
        _slot.release()


def _validate(state: TargetState) -> dict:
    target = state["choices"].get(state["answer"])
    return {"targetId": target, "status": "selected" if target is not None else "abstained"}


def _build():
    graph = StateGraph(TargetState)
    graph.add_node("classify", _classify)
    graph.add_node("interpret", _infer)
    graph.add_node("validate", _validate)
    graph.add_edge(START, "classify")
    graph.add_conditional_edges("classify", lambda state: bool(state["choices"]), {True: "interpret", False: END})
    graph.add_conditional_edges("interpret", lambda state: state["status"] == "answered", {True: "validate", False: END})
    graph.add_edge("validate", END)
    return graph.compile()


_graph = _build()


def refine(query: str) -> dict:
    with tracing_context(enabled=False):
        result = _graph.invoke({"query": query})
    return {"targetId": result["targetId"], "status": result["status"]}
