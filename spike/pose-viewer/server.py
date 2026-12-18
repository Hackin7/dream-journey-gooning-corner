"""Local-only viewer and persistent GPT-SoVITS inference server (Python 3.9+)."""
import argparse
import io
import json
import os
from pathlib import Path
import shutil
import socket
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

PROJECT = Path(__file__).resolve().parents[2]
VIEWER = PROJECT / 'spike' / 'pose-viewer'
STATE = {'state': 'loading', 'message': 'Loading local voice model…'}
LOCK = threading.Lock()
ENGINE = None
WORK = None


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
    except Exception:
        import traceback
        traceback.print_exc()
        STATE.update(state='error', message='Voice model failed to load. Check the server terminal.')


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
        if urlsplit(self.path).path == '/api/status':
            self.respond(200, {**STATE, 'busy': LOCK.locked(), 'max_chars': 400})
        else:
            super().do_GET()

    def do_POST(self):
        if not self.trusted():
            return
        if self.path != '/api/tts':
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
        except (ValueError, TypeError):
            self.respond(400, {'error': 'Enter 1–400 characters and a speed between 0.5 and 1.5'})
            return
        if STATE['state'] != 'ready':
            self.respond(503, {'error': STATE['message']})
            return
        if not LOCK.acquire(blocking=False):
            self.respond(409, {'error': 'Voice model is busy. Wait a moment and try again.'})
            return
        try:
            import numpy as np
            import soundfile as sf
            inputs = dict(text=text.strip(), text_lang='all_ja', ref_audio_path=str(WORK / 'reference.wav'),
                          prompt_text=(WORK / 'reference.auto.txt').read_text(encoding='utf-8-sig'),
                          prompt_lang='all_ja', seed=42, batch_size=1, text_split_method='cut0',
                          parallel_infer=False, speed_factor=speed)
            chunks = []
            for sr, chunk in ENGINE.run(inputs):
                chunks.append(chunk)
            result = io.BytesIO()
            sf.write(result, np.concatenate(chunks), sr, format='WAV', subtype='PCM_16')
            self.respond(200, result.getvalue(), 'audio/wav')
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
