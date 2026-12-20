"""In-memory session and chat message store for non-Electron / browser fallback mode."""
import re
import threading
from datetime import datetime, timezone

SESSION_ID_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$')
VALID_STATUSES = {'initializing', 'running', 'idle', 'error', 'closed'}
VALID_ROLES = {'user', 'assistant', 'tool', 'error', 'system'}


def _now_iso():
    return datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')


def _priority(session):
    if session.get('attentionReason') == 'permission' or session.get('pendingPermissions', 0) > 0:
        return 0
    if session.get('status') in ('running', 'initializing'):
        return 1
    if session.get('status') == 'error' or session.get('attentionReason') == 'error':
        return 2
    if session.get('requiresAttention'):
        return 3
    return 4


def validate_session(data):
    if not isinstance(data, dict):
        raise ValueError('Expected a JSON object')
    agent_id = data.get('id')
    if not isinstance(agent_id, str) or not SESSION_ID_RE.match(agent_id):
        raise ValueError('Bad session id')
    status = data.get('status', 'running')
    if status not in VALID_STATUSES:
        raise ValueError('Bad session status')
    title = data.get('title', 'Untitled session')
    project = data.get('project', '')
    provider = data.get('provider', '')
    updated_at = data.get('updatedAt', _now_iso())
    for key, val in (('title', title), ('project', project), ('provider', provider), ('updatedAt', updated_at)):
        if not isinstance(val, str):
            raise ValueError('Bad ' + key)
    attention_reason = data.get('attentionReason')
    if attention_reason is not None and attention_reason not in {'finished', 'error', 'permission'}:
        raise ValueError('Bad attentionReason')
    return {
        'id': agent_id,
        'title': (title.strip() or 'Untitled session')[:120],
        'project': project[:80],
        'provider': provider[:60],
        'status': status,
        'requiresAttention': bool(data.get('requiresAttention', False)),
        'attentionReason': attention_reason,
        'pendingPermissions': max(0, int(data.get('pendingPermissions', 0) or 0)),
        'updatedAt': updated_at[:40],
    }


def validate_message(data):
    if not isinstance(data, dict):
        raise ValueError('Expected a JSON object')
    text = data.get('text')
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 4000:
        raise ValueError('Enter between 1 and 4000 characters')
    role = data.get('role', 'user')
    if role not in VALID_ROLES:
        raise ValueError('Bad message role')
    timestamp = data.get('timestamp', _now_iso())
    if not isinstance(timestamp, str):
        raise ValueError('Bad timestamp')
    msg_id = data.get('id')
    if msg_id is not None and (not isinstance(msg_id, str) or not 1 <= len(msg_id) <= 120):
        raise ValueError('Bad message id')
    return {
        'id': msg_id,
        'role': role,
        'text': text.strip(),
        'timestamp': timestamp[:40],
    }


class SessionStore:
    def __init__(self, max_messages_per_session=200):
        self._lock = threading.Lock()
        self._sessions = {}
        self._messages = {}
        self._seq = 0
        self._max_messages = max_messages_per_session

    def upsert_session(self, session):
        clean = validate_session(session)
        with self._lock:
            self._sessions[clean['id']] = clean
            self._messages.setdefault(clean['id'], [])
        return dict(clean)

    def record_notification(self, notification):
        agent_id = notification.get('agentId')
        if not isinstance(agent_id, str) or not SESSION_ID_RE.match(agent_id):
            return
        kind = notification.get('kind')
        at = notification.get('at') or _now_iso()
        with self._lock:
            prev = self._sessions.get(agent_id, {
                'id': agent_id,
                'title': notification.get('title') or 'Untitled session',
                'project': notification.get('project') or '',
                'provider': '',
                'status': 'idle',
                'requiresAttention': False,
                'attentionReason': None,
                'pendingPermissions': 0,
                'updatedAt': at,
            })
            updated = dict(prev)
            if notification.get('title'):
                updated['title'] = notification['title']
            if notification.get('project'):
                updated['project'] = notification['project']
            updated['updatedAt'] = at
            if kind == 'permission':
                updated['status'] = 'running'
                updated['requiresAttention'] = True
                updated['attentionReason'] = 'permission'
                updated['pendingPermissions'] = max(1, updated.get('pendingPermissions', 0))
            elif kind == 'resolved':
                updated['pendingPermissions'] = 0
                if updated.get('attentionReason') == 'permission':
                    updated['attentionReason'] = None
                    updated['requiresAttention'] = False
            elif kind == 'failed':
                updated['status'] = 'error'
                updated['requiresAttention'] = True
                updated['attentionReason'] = 'error'
            elif kind == 'finished':
                updated['status'] = 'idle'
                updated['requiresAttention'] = True
                updated['attentionReason'] = 'finished'
            self._sessions[agent_id] = updated
            self._messages.setdefault(agent_id, [])

    def list_sessions(self):
        with self._lock:
            items = [dict(s) for s in self._sessions.values() if s.get('status') != 'closed']
        items.sort(key=lambda s: s.get('updatedAt', ''), reverse=True)
        items.sort(key=_priority)
        return items

    def get_messages(self, agent_id):
        if not SESSION_ID_RE.match(agent_id):
            raise ValueError('Bad session id')
        with self._lock:
            session = self._sessions.get(agent_id)
            if session is None:
                return None, []
            return dict(session), [dict(m) for m in self._messages.get(agent_id, [])]

    def append_message(self, agent_id, data):
        if not SESSION_ID_RE.match(agent_id):
            raise ValueError('Bad session id')
        clean = validate_message(data)
        with self._lock:
            if agent_id not in self._sessions:
                return None
            self._seq += 1
            msg = {
                'id': clean['id'] or f'local-{self._seq}',
                'role': clean['role'],
                'text': clean['text'],
                'timestamp': clean['timestamp'],
                'seq': self._seq,
            }
            bucket = self._messages.setdefault(agent_id, [])
            bucket.append(msg)
            if len(bucket) > self._max_messages:
                del bucket[:-self._max_messages]
            self._sessions[agent_id]['updatedAt'] = msg['timestamp']
            return dict(msg)
