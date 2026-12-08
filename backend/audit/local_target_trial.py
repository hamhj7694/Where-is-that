"""Run fixed Korean intent checks against the already installed local model."""
from time import monotonic

from app import config, local_target_graph as graph, search_intent


CASES = (
    ("남색 우산이 그려진 가방", "가방"),
    ("모자가 그려진 우산", "우산"),
    ("열쇠 말고 같이 두었던 시계를 찾습니다", "시계"),
    ("시계 말고 같이 두었던 열쇠를 찾습니다", "열쇠"),
    ("우산 옆에 놓고 온 모자", "모자"),
    ("모자 옆에 놓고 온 우산", "우산"),
    ("시계와 열쇠를 둘 다 잃어버렸어", None),
    ("검정 가방", "가방"),
    ("가방에 넣을 수 있게 작게 접히는 남색 우산", "우산"),
    ("가방은 찾았고 지갑만 잃어버렸어요", "지갑"),
    ("지갑은 찾았고 가방만 잃어버렸어요", "가방"),
    ("책 옆에 놓고 온 안경", "안경"),
)


if __name__ == "__main__":
    config.LOCAL_TARGET_GRAPH = True
    passed = 0
    for query, expected in CASES:
        start = monotonic()
        result = graph.refine(query)
        chosen = next((word for word, id_ in graph.choices_for(query).items() if id_ == result["targetId"]), None)
        if result["status"] == "skipped":
            existing = search_intent.intent_payload(query, {})["primaryItems"]
            chosen = existing[0] if len(existing) == 1 else None
        ok = chosen == expected and result["status"] in {"selected", "skipped", "abstained"}
        passed += ok
        print(query, expected, chosen, result["status"], round(monotonic() - start, 2), ok, sep=" | ", flush=True)
    print(f"{passed}/{len(CASES)}")
    raise SystemExit(passed != len(CASES))
