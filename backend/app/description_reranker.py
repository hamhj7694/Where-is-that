"""Optional, CPU-only cross-encoder for public descriptions."""
from functools import lru_cache
import math
import os
from pathlib import Path
from threading import Lock


def configured_directory() -> Path | None:
    value = os.getenv("GEUGEO_DESCRIPTION_RERANKER_DIR", "").strip()
    if not value:
        return None
    directory = Path(value)
    return directory if all((directory / name).is_file() for name in ("model_int8.onnx", "tokenizer.json")) else None


class DescriptionReranker:
    def __init__(self, directory: Path):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        ort.disable_telemetry_events()
        self.tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
        self.tokenizer.enable_truncation(max_length=256)
        self.tokenizer.enable_padding(pad_id=self.tokenizer.token_to_id("<pad>"), pad_token="<pad>")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        self.model = ort.InferenceSession(str(directory / "model_int8.onnx"), options, providers=["CPUExecutionProvider"])

    def score(self, query: str, documents: list[str]) -> list[float]:
        import numpy as np

        encoded = self.tokenizer.encode_batch([(query, document) for document in documents])
        logits = self.model.run(["logits"], {
            "input_ids": np.asarray([item.ids for item in encoded], dtype=np.int64),
            "attention_mask": np.asarray([item.attention_mask for item in encoded], dtype=np.int64),
        })[0].flatten().tolist()
        if len(logits) != len(documents) or not all(math.isfinite(value) for value in logits):
            raise ValueError("Invalid description scores")
        return logits


@lru_cache(maxsize=1)
def load_model(directory: Path) -> DescriptionReranker:
    return DescriptionReranker(directory)


inference_slot = Lock()
