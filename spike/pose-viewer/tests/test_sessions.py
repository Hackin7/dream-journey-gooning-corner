import http.client
import json
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server  # noqa: E402
from session_store import SessionStore  # noqa: E402


class SessionApiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        server.WORK = Path(self.tmp.name)
        server.SESSIONS = SessionStore()
        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        self.port = self.httpd.server_port
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    def request(self, method, path, data=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        body = json.dumps(data) if data is not None else None
        hdrs = {'Content-Type': 'application/json'} if data is not None else {}
        hdrs.update(headers or {})
        conn.request(method, path, body=body, headers=hdrs)
        resp = conn.getresponse()
        return resp, resp.read()

    def test_upsert_list_and_chat_messages(self):
        resp, _ = self.request('POST', '/api/sessions', {
            'id': 'sess-1', 'title': 'Refactor overlay', 'project': 'dream-journey', 'status': 'running',
        })
        self.assertEqual(resp.status, 200)

        resp, body = self.request('GET', '/api/sessions')
        self.assertEqual(resp.status, 200)
        sessions = json.loads(body)['sessions']
        self.assertEqual(len(sessions), 1)
        self.assertEqual(sessions[0]['id'], 'sess-1')

        resp, body = self.request('POST', '/api/sessions/sess-1/messages', {
            'role': 'user', 'text': 'Check the layout',
        })
        self.assertEqual(resp.status, 200)
        self.assertEqual(json.loads(body)['message']['text'], 'Check the layout')

        resp, body = self.request('GET', '/api/sessions/sess-1/messages')
        self.assertEqual(resp.status, 200)
        msgs = json.loads(body)['messages']
        self.assertEqual(len(msgs), 1)
        self.assertEqual(msgs[0]['role'], 'user')

    def test_notify_records_session_and_status(self):
        resp, _ = self.request('POST', '/api/notify', {
            'kind': 'permission', 'agentId': 'a-perm', 'title': 'Deploy build', 'project': 'infra',
            'at': '2026-12-20T08:00:00Z',
        })
        self.assertEqual(resp.status, 200)
        resp, body = self.request('GET', '/api/sessions')
        sessions = json.loads(body)['sessions']
        self.assertEqual(sessions[0]['id'], 'a-perm')
        self.assertEqual(sessions[0]['attentionReason'], 'permission')

    def test_rejects_bad_ids_and_unknown_sessions(self):
        self.assertEqual(self.request('GET', '/api/sessions/missing/messages')[0].status, 404)
        self.assertEqual(self.request('POST', '/api/sessions/missing/messages', {'text': 'hi'})[0].status, 404)
        self.assertEqual(self.request('GET', '/api/sessions/..%2Fbad/messages')[0].status, 400)
        self.assertEqual(self.request('POST', '/api/sessions', {'id': 'ok', 'status': 'bogus'})[0].status, 400)

    def test_message_broadcasts_over_sse(self):
        self.request('POST', '/api/sessions', {'id': 'live-1', 'title': 'Live chat', 'status': 'running'})
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        conn.request('GET', '/api/events')
        resp = conn.getresponse()
        resp.fp.readline()  # retry line
        self.request('POST', '/api/sessions/live-1/messages', {'role': 'assistant', 'text': 'Hello from agent'})
        line = b''
        while not line.startswith(b'data:'):
            line = resp.fp.readline()
        payload = json.loads(line[5:])
        self.assertEqual(payload['kind'], 'session_message')
        self.assertEqual(payload['message']['text'], 'Hello from agent')
        conn.close()


if __name__ == '__main__':
    unittest.main()
