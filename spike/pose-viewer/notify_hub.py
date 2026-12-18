"""In-memory fan-out of Paseo notifications to Server-Sent Event subscribers."""
import queue
import threading

KINDS = {'finished', 'permission', 'failed', 'resolved'}


def validate_notification(data):
    """Return a clean notification dict or raise ValueError."""
    if not isinstance(data, dict):
        raise ValueError('Expected a JSON object')
    kind, agent_id = data.get('kind'), data.get('agentId')
    if kind not in KINDS:
        raise ValueError('Unknown kind')
    if not isinstance(agent_id, str) or not 1 <= len(agent_id) <= 200:
        raise ValueError('Bad agentId')
    clean = {'kind': kind, 'agentId': agent_id}
    for key, limit in (('title', 80), ('project', 80), ('at', 40)):
        value = data.get(key, '')
        if not isinstance(value, str):
            raise ValueError('Bad ' + key)
        clean[key] = value[:limit]
    return clean


class NotifyHub:
    def __init__(self):
        self._lock = threading.Lock()
        self._subscribers = set()

    def publish(self, notification):
        with self._lock:
            subscribers = list(self._subscribers)
        for q in subscribers:
            q.put(notification)

    def subscribe(self):
        q = queue.Queue()
        with self._lock:
            self._subscribers.add(q)
        return q

    def unsubscribe(self, q):
        with self._lock:
            self._subscribers.discard(q)
