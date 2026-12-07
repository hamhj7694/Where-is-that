"""Evaluate the public text gate on archived source pages, without any API requests."""
import argparse
from contextlib import nullcontext
import json
from pathlib import Path
import sqlite3
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import police_api, search_intent


def evaluate(cache: Path):
    records = {}
    with sqlite3.connect(cache.resolve().as_uri() + "?mode=ro", uri=True) as db:
        for payload, in db.execute(
            "SELECT payload_json FROM lostfound_cache WHERE cache_key LIKE 'period:v2:%' ORDER BY fetched_at, cache_key"
        ):
            for row in json.loads(payload).get("items", []):
                records[row["id"]] = row
    query = "가방에 넣을 수 있게 작게 접히는 남색 우산"
    umbrellas, bags = [], []
    for row in records.values():
        text = " ".join(str(row.get(k) or "") for k in ("name", "subject", "category", "notes")).lower()
        if "우산" in row.get("name", ""):
            umbrellas.append(row)
        elif "가방" in row.get("category", "") and not any(t in text for t in ("우산", "양산", "umbrella")):
            bags.append(row)
    output = {"uniqueRecords": len(records), "umbrellaInTitle": len(umbrellas), "bagsWithoutUmbrellaText": len(bags)}
    for key, context in (("originalWords", patch.object(search_intent, "focused_item_query", lambda q: q)),
                         ("itemRoles", nullcontext())):
        with context:
            terms = police_api._public_text_query_terms(search_intent.focused_item_query(query))
            def admitted(row):
                evidence = search_intent.text_evidence(query, row)
                return police_api.has_period_text_evidence({**row, "searchEvidence": evidence}, terms)
            output[key] = {"umbrellaTitlesAdmitted": sum(map(admitted, umbrellas)),
                           "bagRecordsAdmitted": sum(map(admitted, bags))}
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("public_cache", type=Path)
    args = parser.parse_args()
    print(json.dumps(evaluate(args.public_cache), indent=2))
