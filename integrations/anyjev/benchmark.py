"""Paired, illustrative labelled synthetic routing cases; no production accuracy claim."""
import argparse
import json
import time
from pathlib import Path
from anyjev import Decider, Question, Tacit
from anyjev.backends.hf import HFBackend
from anyjev.tacit import TransformersEngine

CASES = [
    ("Find primary sources about a company", "search"),
    ("Find the original official documentation for this API", "search"),
    ("Locate new public research on model routing", "search"),
    ("Condense this supplied report into three sentences", "summarize"),
    ("Summarize the attached transcript without browsing", "summarize"),
    ("Extract the key points from these provided notes", "summarize"),
    ("Find the reason the failing unit test crashes", "debug"),
    ("Diagnose why this code returns the wrong result", "debug"),
    ("Identify the bug in this stack trace", "debug"),
    ("Translate this paragraph into Norwegian", "translate"),
    ("Translate these Spanish sentences to English", "translate"),
    ("Render this English text in French", "translate"),
]
OPTIONS = ["search", "summarize", "debug", "translate"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--model-id", required=True)
    parser.add_argument("--out", required=True, type=Path)
    a = parser.parse_args()
    b = HFBackend(str(a.model), device="cpu", dtype="float32", batch_size=2,
                  local_files_only=True, trust_remote_code=False)
    tacit = Tacit(TransformersEngine(b.model, b.tokenizer), b.tokenizer, adaptive=False, batch_size=2)
    raw = Decider(b, level="raw", shared_prefix=False)
    l0 = Decider(b, level="L0", prior="content_free", shared_prefix=False)
    cases = []
    for i, (state, expected) in enumerate(CASES):
        options = OPTIONS[i % len(OPTIONS):] + OPTIONS[:i % len(OPTIONS)]
        q = Question.choice("Which single capability should handle the request?", options)
        for name, runner in [("raw", raw), ("L0", l0), ("tacit", tacit)]:
            start = time.monotonic()
            if name == "tacit":
                d = runner.decide(state, q.text, options)
                answer, probs = d["answer"], d["probs"]
            else:
                d = runner.decide(state, [q], require=name)[0]
                answer, probs = d.argmax, d.distribution
            cases.append(dict(case=i, method=name, expected=expected, answer=answer,
                              probabilities=probs, seconds=time.monotonic()-start))
        print(f"case {i+1}/{len(CASES)}", flush=True)
    summary = {}
    for name in ["raw", "L0", "tacit"]:
        rows = [r for r in cases if r["method"] == name]
        summary[name] = {"correct": sum(r["expected"] == r["answer"] for r in rows),
                         "n": len(rows), "mean_seconds": sum(r["seconds"] for r in rows)/len(rows)}
    result = {"source": "synthetic hand-labelled capability routing", "model": a.model_id,
              "summary": summary, "cases": cases}
    with a.out.open("x") as f:
        json.dump(result, f, indent=2, allow_nan=False)
    print(json.dumps(summary), flush=True)


if __name__ == "__main__":
    main()
