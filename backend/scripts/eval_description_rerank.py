"""Offline F2 description ranking trial using the branch's public evidence scoring."""
import argparse
import json
from pathlib import Path
from statistics import median
import sys
from time import perf_counter

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
from app import police_api, search_intent


def evaluate(model_dir: Path):
    fixture = json.loads((BACKEND / "audit/description_rerank_cases.json").read_text(encoding="utf-8"))
    rows = [dict(id=key, name=name, category=category, notes=notes)
            for key, name, category, notes in fixture["records"]]
    start = perf_counter()
    tokenizer = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=256)
    tokenizer.enable_padding(pad_id=tokenizer.token_to_id("<pad>"), pad_token="<pad>")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    model = ort.InferenceSession(str(model_dir / "model_int8.onnx"), options, providers=["CPUExecutionProvider"])
    load_ms = round((perf_counter() - start) * 1000)
    cases = []
    for query, expected in fixture["queries"]:
        terms = police_api._public_text_query_terms(query)
        candidates = []
        for row in rows:
            evidence = search_intent.text_evidence(query, row)
            if not police_api.has_period_text_evidence({**row, "searchEvidence": evidence}, terms):
                continue
            candidates.append((row, search_intent.evidence_tier(evidence),
                               search_intent.public_context_score(evidence) or 0,
                               police_api.text_signal_score(row, {}, query)))
        candidates.sort(key=lambda entry: entry[1:], reverse=True)
        before = [row["id"] for row, *_ in candidates]
        after = list(before)
        start = perf_counter()
        if candidates:
            pairs = [(query, " ".join([r["name"], r["category"], r["notes"]])) for r, *_ in candidates]
            encoded = tokenizer.encode_batch(pairs)
            scores = model.run(["logits"], {
                "input_ids": np.asarray([item.ids for item in encoded], dtype=np.int64),
                "attention_mask": np.asarray([item.attention_mask for item in encoded], dtype=np.int64),
            })[0].flatten()
            # Reorder only within the same registry-evidence tier. Stable ties keep their order.
            order = sorted(range(len(before)), key=lambda i: (candidates[i][1], scores[i]), reverse=True)
            after = [before[i] for i in order]
        elapsed = round((perf_counter() - start) * 1000)
        cases.append(dict(query=query, expected=expected, candidates=len(before),
                          before=before.index(expected) + 1 if expected in before else None,
                          after=after.index(expected) + 1 if expected in after else None, elapsed_ms=elapsed))
    def metrics(key):
        ranks = [case[key] for case in cases if case[key] is not None]
        return dict(retrieved=len(ranks), hit1=ranks.count(1), hit5=sum(r <= 5 for r in ranks),
                    mrr=round(sum(1 / r for r in ranks) / len(cases), 4))
    return dict(cases=cases, baseline=metrics("before"), reranked=metrics("after"),
                load_ms=load_ms, median_rerank_ms=median(c["elapsed_ms"] for c in cases))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model_dir", type=Path, help="Local tokenizer.json and model_int8.onnx")
    args = parser.parse_args()
    print(json.dumps(evaluate(args.model_dir), ensure_ascii=False, indent=2))
