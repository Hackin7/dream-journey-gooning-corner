import http.client
import json
import sys
import tempfile
import threading
import unittest
import wave
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server  # noqa: E402
from notify_hub import validate_notification  # noqa: E402
from voice_lines import LINES, missing_lines  # noqa: E402

VALID = {'kind': 'finished', 'agentId': 'a1', 'title': 'Fix login', 'project': 'proj', 'at': '2026-12-18T00:00:00Z'}


class ValidationTests(unittest.TestCase):
    def test_validate_truncates_title(self):
        n = validate_notification({**VALID, 'title': 'x' * 500})
        self.assertEqual(len(n['title']), 80)
        self.assertEqual(validate_notification({**VALID, 'title': '<b>x</b>'})['title'], '<b>x</b>')

    def test_validate_rejects_unknown_kind(self):
        with self.assertRaises(ValueError):
            validate_notification({**VALID, 'kind': 'exploded'})
        with self.assertRaises(ValueError):
            validate_notification(['not', 'an', 'object'])

    def test_missing_lines(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(sorted(missing_lines(Path(d))), sorted(LINES))
            self.assertEqual(len(LINES), 5)


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        server.WORK = Path(self.tmp.name)
        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        self.port = self.httpd.server_port
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    def request(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        conn.request(method, path, body=body, headers=headers or {})
        resp = conn.getresponse()
        return resp, resp.read()

    def post_json(self, data, headers=None):
        return self.request('POST', '/api/notify', json.dumps(data),
                            {'Content-Type': 'application/json', **(headers or {})})

    def test_notify_then_event_stream(self):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        conn.request('GET', '/api/events')
        resp = conn.getresponse()
        self.assertEqual(resp.getheader('Content-Type'), 'text/event-stream')
        self.assertEqual(resp.fp.readline().strip(), b'retry: 3000')
        status, _ = self.post_json(VALID)
        self.assertEqual(status.status, 200)
        line = b''
        while not line.startswith(b'data:'):
            line = resp.fp.readline()
        self.assertEqual(json.loads(line[5:])['agentId'], 'a1')
        conn.close()

    def test_notify_rejects_foreign_origin(self):
        resp, _ = self.post_json(VALID, {'Origin': 'http://evil.example'})
        self.assertEqual(resp.status, 403)

    def test_notify_bad_body(self):
        resp, _ = self.post_json({'kind': 'nope'})
        self.assertEqual(resp.status, 400)

    def test_lines_listing_and_file(self):
        lines = server.WORK / 'lines'
        lines.mkdir()
        with wave.open(str(lines / 'finished-1.wav'), 'wb') as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(8000)
            w.writeframes(b'\0\0' * 80)
        resp, body = self.request('GET', '/api/lines')
        self.assertEqual(json.loads(body), {'lines': ['finished-1']})
        resp, _ = self.request('GET', '/api/lines/finished-1.wav')
        self.assertEqual((resp.status, resp.getheader('Content-Type')), (200, 'audio/wav'))
        self.assertEqual(self.request('GET', '/api/lines/..%2Fx.wav')[0].status, 404)
        self.assertEqual(self.request('GET', '/api/lines/nope-1.wav')[0].status, 404)


if __name__ == '__main__':
    unittest.main()
