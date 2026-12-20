"""Local-only viewer and persistent GPT-SoVITS inference server (Python 3.9+)."""
import argparse
import io
import json
import queue
import os
from pathlib import Path
import shutil
import socket
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from notify_hub import NotifyHub, validate_notification  # noqa: E402
from session_store import SESSION_ID_RE, SessionStore  # noqa: E402
from voice_lines import (LINES, LINE_NAME_RE, PREFERRED_STYLE, SAMPLING, available_lines,  # noqa: E402
                         line_path, record_line, stale_lines)
from voice_dataset import dataset_root, records, save_labels, style_references, reference_for

PROJECT = Path(__file__).resolve().parents[2]
VIEWER = PROJECT / 'spike' / 'pose-viewer'
STATE = {'state': 'loading', 'message': 'Loading local voice model…'}
LOCK = threading.Lock()
ENGINE = None
ACTIVE_MODEL = 'original'
WORK = None
HUB = NotifyHub()
SESSIONS = SessionStore()


class LocalHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = False

    def server_bind(self):
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def load_engine():
    global ENGINE
    try:
        os.environ.update(HF_HOME=str(WORK / 'hf-cache'), NLTK_DATA=str(WORK / 'nltk_data'),
                          HF_HUB_DISABLE_SYMLINKS_WARNING='1', GRADIO_ANALYTICS_ENABLED='False',
                          MPLCONFIGDIR=str(WORK / 'mpl-cache'), version='v2')
        import imageio_ffmpeg
        local_bin = WORK / 'bin'
        local_bin.mkdir(exist_ok=True)
        if not (local_bin / 'ffmpeg.exe').exists():
            shutil.copyfile(imageio_ffmpeg.get_ffmpeg_exe(), local_bin / 'ffmpeg.exe')
        os.environ['PATH'] = str(local_bin) + os.pathsep + os.environ['PATH']
        repo = WORK / 'GPT-SoVITS'
        os.chdir(repo)
        sys.path[:0] = [str(repo), str(repo / 'GPT_SoVITS')]
        from TTS_infer_pack.TTS import TTS, TTS_Config
        from TTS_infer_pack.TextPreprocessor import TextPreprocessor
        base = 'GPT_SoVITS/pretrained_models/'
        config = TTS_Config({'version': 'v2', 'custom': dict(
            device='cuda', is_half=True, version='v2',
            bert_base_path=base + 'chinese-roberta-wwm-ext-large',
            cnhuhbert_base_path=base + 'chinese-hubert-base',
            t2s_weights_path=base + 'gsv-v2final-pretrained/s1bert25hz-5kh-longer-epoch=12-step=369668.ckpt',
            vits_weights_path=base + 'gsv-v2final-pretrained/s2G2333k.pth')})
        if not (WORK / 'reference.wav').is_file() or not (WORK / 'reference.auto.txt').is_file():
            raise RuntimeError('Missing reference.wav or reference.auto.txt in the voice folder')
        ENGINE = TTS(config)
        # This pinned release defaults two preprocessing entry points to v1,
        # even for v2 checkpoints. v1 turns Japanese pitch symbols into UNK.
        class ModelTextPreprocessor(TextPreprocessor):
            def preprocess(self, text, lang, text_split_method, version=None):
                return super().preprocess(text, lang, text_split_method, version or ENGINE.configs.version)

            def segment_and_extract_feature_for_text(self, text, language, version=None):
                return super().segment_and_extract_feature_for_text(text, language, version or ENGINE.configs.version)

        ENGINE.text_preprocessor = ModelTextPreprocessor(ENGINE.bert_model, ENGINE.bert_tokenizer, ENGINE.configs.device)
        STATE.update(state='ready', message='Local reference voice ready · reference transcript is unreviewed')
        print('Voice model ready.', flush=True)
        generate_missing_lines()
    except Exception:
        import traceback
        traceback.print_exc()
        STATE.update(state='error', message='Voice model failed to load. Check the server terminal.')


def model_paths(model):
    if model == 'original':
        base = WORK / 'GPT-SoVITS/GPT_SoVITS/pretrained_models/gsv-v2final-pretrained'
        return base / 's1bert25hz-5kh-longer-epoch=12-step=369668.ckpt', base / 's2G2333k.pth'
    if model == 'dj-v1':
        base = WORK / 'dj-v1/selected'
        return base / 'gpt.ckpt', base / 'sovits.pth'
    raise ValueError('Unknown voice model')


def available_models():
    models = {'original': 'Original GPT-SoVITS'}
    if WORK and all(p.is_file() for p in model_paths('dj-v1')):
        models['dj-v1'] = 'Dream Journey v1 · fine-tuned'
    return models


def select_model(model):
    """Caller holds LOCK. A partially loaded pair must never be reused."""
    global ACTIVE_MODEL
    if ACTIVE_MODEL == model:
        return
    gpt, sovits = model_paths(model)
    ACTIVE_MODEL = None
    ENGINE.init_t2s_weights(str(gpt))
    ENGINE.init_vits_weights(str(sovits))
    ENGINE.prompt_cache['ref_audio_path'] = None
    ACTIVE_MODEL = model


def synthesize(text, speed=1, style='original', model='original'):
    """Run GPT-SoVITS for one line and return WAV bytes. Caller holds LOCK."""
    import numpy as np
    import soundfile as sf
    reference, prompt = reference_for(WORK, style)
    select_model(model)
    inputs = dict(text=text, text_lang='all_ja', ref_audio_path=str(reference),
                  prompt_text=prompt,
                  prompt_lang='all_ja', seed=42, batch_size=1, text_split_method='cut0',
                  parallel_infer=False, speed_factor=speed, **SAMPLING)
    chunks = []
    for sr, chunk in ENGINE.run(inputs):
        chunks.append(chunk)
    result = io.BytesIO()
    sf.write(result, np.concatenate(chunks), sr, format='WAV', subtype='PCM_16')
    return result.getvalue()


def generate_missing_lines():
    """(Re)generate overlay lines that are missing or stale, preferring an approved calm reference."""
    style = PREFERRED_STYLE if PREFERRED_STYLE in style_references(WORK) else 'original'
    try:
        ref = reference_for(WORK, style)
    except (ValueError, OSError):
        ref = None
    for name in stale_lines(WORK, style, ref):
        try:
            with LOCK:
                audio = synthesize(LINES[name], 1, style)
            path = line_path(WORK, name)
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(audio)
            record_line(WORK, name, style, ref)
            print('Generated voice line', name, 'with style', style, flush=True)
        except Exception:
            import traceback
            traceback.print_exc()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(VIEWER), **kwargs)

    def trusted(self):
        expected = {'localhost:' + str(self.server.server_port), '127.0.0.1:' + str(self.server.server_port)}
        if self.headers.get('Host') not in expected:
            self.send_error(403, 'Local access only')
            return False
        origin = self.headers.get('Origin')
        if origin and origin not in {'http://' + h for h in expected}:
            self.send_error(403, 'Same-origin requests only')
            return False
        return True

    def send_header(self, keyword, value):
        if keyword.lower() == 'cache-control':
            self._cache_control_sent = True
        super().send_header(keyword, value)

    def end_headers(self):
        # Static files otherwise carry only Last-Modified, which lets Chromium reuse stale
        # JS modules for hours (e.g. after a branch switch). no-cache revalidates via 304.
        if not getattr(self, '_cache_control_sent', False):
            super().send_header('Cache-Control', 'no-cache')
        self._cache_control_sent = False
        super().end_headers()

    def respond(self, code, body, content_type='application/json'):
        if isinstance(body, dict):
            body = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass  # A browser Stop discards the result; in-flight GPU work still finishes.

    def do_GET(self):
        if not self.trusted():
            return
        path = urlsplit(self.path).path
        if path == '/api/status':
            self.respond(200, {**STATE, 'busy': LOCK.locked(), 'max_chars': 400, 'models': available_models()})
        elif path == '/api/voice-data':
            self.respond(200, {'clips': records(WORK)})
        elif path == '/api/voice-styles':
            self.respond(200, {'styles': [{'id': 'original', 'label': 'Original reference'}] +
                         [{'id': style, 'label': style, 'clip': item['id']} for style, item in sorted(style_references(WORK).items())]})
        elif path.startswith('/voice-data/'):
            self.directory = str(dataset_root(WORK))
            self.path = self.path[len('/voice-data'):]
            super().do_GET()
        elif path == '/api/events':
            self.stream_events()
        elif path == '/api/sessions':
            self.respond(200, {'ok': True, 'sessions': SESSIONS.list_sessions()})
        elif path.startswith('/api/sessions/') and path.endswith('/messages'):
            agent_id = unquote(path[len('/api/sessions/'):-len('/messages')])
            if not SESSION_ID_RE.match(agent_id):
                self.respond(400, {'error': 'Bad session id'})
                return
            session, messages = SESSIONS.get_messages(agent_id)
            if session is None:
                self.respond(404, {'error': 'Unknown session'})
            else:
                self.respond(200, {'ok': True, 'agent': session, 'messages': messages})
        elif path == '/api/lines':
            self.respond(200, {'lines': available_lines(WORK)})
        elif path.startswith('/api/lines/'):
            name = path[len('/api/lines/'):]
            name = name[:-4] if name.endswith('.wav') else ''
            if LINE_NAME_RE.match(name) and name in LINES and line_path(WORK, name).is_file():
                self.respond(200, line_path(WORK, name).read_bytes(), 'audio/wav')
            else:
                self.respond(404, {'error': 'Unknown line'})
        else:
            super().do_GET()

    def stream_events(self):
        q = HUB.subscribe()
        try:
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(b'retry: 3000\n\n')
            self.wfile.flush()
            while True:
                try:
                    message = 'data: ' + json.dumps(q.get(timeout=15), ensure_ascii=False) + '\n\n'
                except queue.Empty:
                    message = ': ping\n\n'
                self.wfile.write(message.encode('utf-8'))
                self.wfile.flush()
        except OSError:
            pass  # Subscriber went away.
        finally:
            HUB.unsubscribe(q)

    def accept_notify(self):
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 4096 or self.headers.get_content_type() != 'application/json':
                raise ValueError('Expected a small JSON request')
            notification = validate_notification(json.loads(self.rfile.read(length)))
        except ValueError:
            self.respond(400, {'error': 'Invalid notification'})
            return
        SESSIONS.record_notification(notification)
        HUB.publish(notification)
        self.respond(200, {'ok': True})

    def accept_session(self):
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 8192 or self.headers.get_content_type() != 'application/json':
                raise ValueError('Expected a small JSON request')
            saved = SESSIONS.upsert_session(json.loads(self.rfile.read(length)))
        except (ValueError, TypeError) as error:
            self.respond(400, {'error': str(error)})
            return
        HUB.publish({'kind': 'sessions_changed', 'agentId': saved['id']})
        self.respond(200, {'ok': True, 'session': saved})

    def accept_session_message(self, agent_id):
        if not SESSION_ID_RE.match(agent_id):
            self.respond(400, {'error': 'Bad session id'})
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 16384 or self.headers.get_content_type() != 'application/json':
                raise ValueError('Expected a JSON message request')
            msg = SESSIONS.append_message(agent_id, json.loads(self.rfile.read(length)))
        except (ValueError, TypeError) as error:
            self.respond(400, {'error': str(error)})
            return
        if msg is None:
            self.respond(404, {'error': 'Unknown session'})
            return
        HUB.publish({'kind': 'session_message', 'agentId': agent_id, 'message': msg})
        self.respond(200, {'ok': True, 'message': msg})

    def do_POST(self):
        if not self.trusted():
            return
        if self.path == '/api/voice-labels':
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 2000000 or self.headers.get_content_type() != 'application/json':
                    raise ValueError('Expected clip annotations as JSON')
                saved = save_labels(WORK, json.loads(self.rfile.read(length)))
                self.respond(200, {'saved': saved})
            except (ValueError, TypeError) as error:
                self.respond(400, {'error': str(error)})
            return
        path = urlsplit(self.path).path
        if path == '/api/notify':
            self.accept_notify()
            return
        if path == '/api/sessions':
            self.accept_session()
            return
        if path.startswith('/api/sessions/') and path.endswith('/messages'):
            agent_id = unquote(path[len('/api/sessions/'):-len('/messages')])
            self.accept_session_message(agent_id)
            return
        if path != '/api/tts':
            self.respond(404, {'error': 'Unknown endpoint'})
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 8192 or self.headers.get_content_type() != 'application/json':
                raise ValueError('Expected a small JSON request')
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError('Expected a JSON object')
            text = data.get('text')
            if not isinstance(text, str) or not 1 <= len(text.strip()) <= 400:
                raise ValueError('Enter between 1 and 400 characters')
            speed = data.get('speed', 1)
            if isinstance(speed, bool) or not isinstance(speed, (int, float)) or not 0.5 <= speed <= 1.5:
                raise ValueError('Speed must be between 0.5 and 1.5')
            style = data.get('style', 'original')
            model = data.get('model', 'original')
            if not isinstance(model, str) or model not in available_models():
                self.respond(400, {'error': 'Selected voice model is unavailable'})
                return
            if not isinstance(style, str):
                raise ValueError('Invalid emotion')
            reference_for(WORK, style)
        except (ValueError, TypeError):
            self.respond(400, {'error': 'Check text, speed, and that the selected emotion has an approved 3–10 second reference clip'})
            return
        if STATE['state'] != 'ready':
            self.respond(503, {'error': STATE['message']})
            return
        if not LOCK.acquire(blocking=False):
            self.respond(409, {'error': 'Voice model is busy. Wait a moment and try again.'})
            return
        try:
            self.respond(200, synthesize(text.strip(), speed, style, model), 'audio/wav')
        except Exception:
            import traceback
            traceback.print_exc()
            self.respond(500, {'error': 'Speech generation failed. Check the server terminal.'})
        finally:
            LOCK.release()


def main():
    global WORK
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=9870)
    parser.add_argument('--voice-dir', type=Path, default=PROJECT / '.voice-work')
    args = parser.parse_args()
    WORK = args.voice_dir.resolve()
    server = LocalHTTPServer(('127.0.0.1', args.port), Handler)
    print('Open http://localhost:%s · loading voice model in background' % args.port, flush=True)
    threading.Thread(target=load_engine, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
