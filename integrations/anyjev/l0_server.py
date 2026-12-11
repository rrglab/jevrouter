"""Loopback-only bridge for pinned AnyJev Decider; no model downloads at runtime."""
import argparse
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from anyjev import Decider, Question


def make_server(decider, port=8101):
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def reply(self, status, data):
            body = json.dumps(data, allow_nan=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            self.reply(200, {"ok": True, "level": "L0"}) if self.path == "/health" else self.reply(404, {})

        def do_POST(self):
            if self.path != "/v1/decide":
                return self.reply(404, {})
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if size <= 0 or size > 1048576:
                    raise ValueError("invalid request size")
                items = json.loads(self.rfile.read(size))["items"]
                if not isinstance(items, list) or not items:
                    raise ValueError("items must be a nonempty array")
                decisions = []
                with lock:
                    for item in items:
                        kind, text = item["kind"], item["question"]
                        if not isinstance(text, str) or not isinstance(item["state"], str):
                            raise ValueError("invalid text")
                        if kind == "choice":
                            q = Question.choice(text, item["options"])
                        elif kind == "score":
                            q = Question.score(text, levels=item["options"])
                        elif kind == "yes_no":
                            q = Question.noul(text)
                        else:
                            raise ValueError("unknown kind")
                        result = decider.decide(item["state"], [q], level="L0", require="L0")[0]
                        decisions.append({"answer": result.argmax,
                                          "index": q.options.index(result.argmax),
                                          "probs": result.distribution,
                                          "route": "decider", "level": result.level})
                return self.reply(200, {"decisions": decisions})
            except (ValueError, TypeError, KeyError, AttributeError):
                return self.reply(400, {"error": "invalid decision request"})
            except Exception:
                return self.reply(502, {"error": "decision backend failed"})

        def log_message(self, *args):
            pass

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def main():
    from anyjev.backends.hf import HFBackend
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--port", type=int, default=8101)
    args = parser.parse_args()
    if not args.model.is_dir():
        parser.error("model must be a local checkpoint directory")
    backend = HFBackend(str(args.model.resolve()), device="cpu", dtype="float32",
                        local_files_only=True, trust_remote_code=False)
    # Content-free prior avoids dependence on previous callers' inputs.
    decider = Decider(backend, level="L0", prior="content_free", shared_prefix=False)
    make_server(decider, args.port).serve_forever()


if __name__ == "__main__":
    main()
