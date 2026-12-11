import json
import threading
import unittest
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from anyjev import Decider
from anyjev.backends.fake import FakeBackend
from l0_server import make_server


class BridgeTest(unittest.TestCase):
    def test_http(self):
        server = make_server(Decider(FakeBackend(lambda s, o: 0.0), prior="content_free"), 0)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{server.server_port}/v1/decide"
            items = [{"state": "sample", "question": "Which?", "kind": k, "options": o}
                     for k, o in [("choice", ["a", "b"]), ("score", ["low", "high"]), ("yes_no", ["Yes", "No"])]]
            def request(items):
                return urlopen(Request(url, json.dumps({"items": items}).encode(),
                                       {"Content-Type": "application/json"}), timeout=5)
            with request(items) as result:
                decisions = json.load(result)["decisions"]
            self.assertEqual(len(decisions), 3)
            for d in decisions:
                self.assertEqual(d["level"], "L0")
                self.assertEqual(d["route"], "decider")
                self.assertAlmostEqual(sum(d["probs"].values()), 1.0)
            with self.assertRaises(HTTPError) as err:
                request([dict(items[0], kind="unsupported")])
            self.assertEqual(err.exception.code, 400)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == "__main__":
    unittest.main()
