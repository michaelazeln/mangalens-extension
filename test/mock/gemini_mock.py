#!/usr/bin/env python3
"""Stand-in for the Gemini API for tests: knows the synthetic test pages and answers like the
real service (streamed JSON with realistic timing), without any network or key.

  GET  /v1beta/models
  POST /v1beta/models/<m>:streamGenerateContent?alt=sse   page analysis (finds the page by its pixels)
  POST /v1beta/models/<m>:generateContent                 image model (returns the crop unchanged) / checks
  POST /__mock/mode   {"ttft": s, "tps": tokens/s, "limit": max parallel before 429, "box_noise": n}
  GET  /__mock/stats  requests seen, peak parallel requests, 429s sent
"""
import base64, json, os, random, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, '..', 'pages', 'assets')
PAGES = {}
MODE = dict(ttft=float(os.environ.get('MOCK_TTFT', 0.9)), tps=float(os.environ.get('MOCK_TPS', 170)), limit=0, box_noise=4)
STATS = dict(analyze=0, image=0, rejected=0, active=0, peak=0, out_tokens=0, src_fields=0, starts=[], thinking=[])
LOCK = threading.Lock()
SMALL = 160


def load_pages():
    syn = json.load(open(os.path.join(ASSETS, 'synthetic_regions.json')))
    for name, regs in syn.items():
        img = cv2.imread(os.path.join(ASSETS, name), cv2.IMREAD_GRAYSCALE)
        if img is None:
            continue
        sc = SMALL / img.shape[1]
        PAGES[name] = dict(w=img.shape[1], h=img.shape[0], regions=regs, small=cv2.resize(img, (SMALL, max(1, round(img.shape[0] * sc))), interpolation=cv2.INTER_AREA))


def locate(b64):
    """Which page (and which vertical slice of it) is this image?"""
    arr = np.frombuffer(base64.b64decode(b64), np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_GRAYSCALE)
    if img is None:
        return None
    t = cv2.resize(img, (SMALL, max(1, round(img.shape[0] * SMALL / img.shape[1]))), interpolation=cv2.INTER_AREA)
    best = None
    for name, P in PAGES.items():
        s = P['small']
        if t.shape[0] > s.shape[0] + 2:
            continue
        tt = t[: s.shape[0]]
        r = cv2.matchTemplate(s, tt, cv2.TM_CCOEFF_NORMED)
        _, score, _, loc = cv2.minMaxLoc(r)
        if best is None or score > best[0]:
            best = (score, name, loc[1] / SMALL * P['w'], tt.shape[0] / SMALL * P['w'])
    if not best or best[0] < 0.55:
        return None
    return best[1], best[2], best[3]


def regions_for(name, y0, ch, with_src):
    P = PAGES[name]
    w = P['w']
    out = []
    n = MODE['box_noise']
    for r in P['regions']:
        x0b, y0b, x1b, y1b = r['box']
        if y1b <= y0 or y0b >= y0 + ch:
            continue
        cy0, cy1 = max(y0b, y0), min(y1b, y0 + ch)
        if (cy1 - cy0) / max(1, y1b - y0b) < 0.35:
            continue
        box = [round((cy0 - y0) / ch * 1000), round(x0b / w * 1000), round((cy1 - y0) / ch * 1000), round(x1b / w * 1000)]
        box = [max(0, min(1000, v + random.randint(-n, n))) for v in box]
        item = dict(box_2d=box, kind=r['kind'])
        if with_src:
            item['src'] = r['src']
        item['tr'] = r['tr']
        for k in ('vertical', 'angle', 'style', 'font'):
            if r.get(k):
                item[k] = r[k]
        out.append(item)
    return out


class H(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')

    def send_json(self, obj, code=200):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.cors()
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        if self.path.startswith('/__mock/stats'):
            with LOCK:
                return self.send_json(STATS)
        if '/models' in self.path:
            return self.send_json({'models': [
                {'name': 'models/gemini-3.6-flash', 'displayName': 'Gemini 3.6 Flash', 'supportedGenerationMethods': ['generateContent'], 'thinking': True},
                {'name': 'models/gemini-3.5-flash-lite', 'displayName': 'Gemini 3.5 Flash Lite', 'supportedGenerationMethods': ['generateContent']},
                {'name': 'models/gemini-3.1-flash-image', 'displayName': 'Gemini 3.1 Flash Image', 'supportedGenerationMethods': ['generateContent']},
            ]})
        self.send_json({'error': {'message': 'not found'}}, 404)

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n) if n else b'{}'
        try:
            body = json.loads(raw or b'{}')
        except Exception:
            body = {}
        if self.path.startswith('/__mock/mode'):
            MODE.update({k: v for k, v in body.items() if k in MODE})
            if body.get('reset'):
                with LOCK:
                    STATS.update(analyze=0, image=0, rejected=0, active=0, peak=0, out_tokens=0, src_fields=0, starts=[], thinking=[])
            return self.send_json(MODE)
        if ':streamGenerateContent' in self.path:
            return self.analyze(body)
        if ':generateContent' in self.path:
            return self.generate(body)
        self.send_json({'error': {'message': 'not found'}}, 404)

    def generate(self, body):
        gen = body.get('generationConfig') or {}
        parts = (body.get('contents') or [{}])[0].get('parts') or []
        img = next((p['inlineData'] for p in parts if 'inlineData' in p), None)
        if 'image' in self.path and img:
            with LOCK:
                STATS['image'] += 1
            time.sleep(1.2)
            # the crop comes back unchanged: the extension must notice nothing was lettered
            return self.send_json({'candidates': [{'content': {'parts': [{'inlineData': img}]}, 'finishReason': 'STOP'}], 'usageMetadata': {}})
        return self.send_json({'candidates': [{'content': {'parts': [{'text': json.dumps({'found': [False] * 8})}]}, 'finishReason': 'STOP'}], 'usageMetadata': {}})

    def analyze(self, body):
        gen = body.get('generationConfig') or {}
        with LOCK:
            if MODE['limit'] and STATS['active'] >= MODE['limit']:
                STATS['rejected'] += 1
                reject = True
            else:
                reject = False
                STATS['active'] += 1
                STATS['peak'] = max(STATS['peak'], STATS['active'])
                STATS['analyze'] += 1
                STATS['starts'].append(round(time.time(), 3))
                STATS['thinking'].append((gen.get('thinkingConfig') or {}).get('thinkingLevel', ''))
        if reject:
            return self.send_json({'error': {'code': 429, 'message': 'Resource exhausted: rate limit (per minute)', 'status': 'RESOURCE_EXHAUSTED', 'details': [{'@type': 'type.googleapis.com/google.rpc.RetryInfo', 'retryDelay': '1s'}]}}, 429)
        try:
            schema = gen.get('responseJsonSchema') or {}
            props = (((schema.get('properties') or {}).get('regions') or {}).get('items') or {}).get('properties') or {}
            with_src = 'src' in props or not props
            parts = (body.get('contents') or [{}])[0].get('parts') or []
            img = next((p['inlineData']['data'] for p in parts if 'inlineData' in p), '')
            hit = locate(img) if img else None
            regions = regions_for(hit[0], hit[1], hit[2], with_src) if hit else []
            answer = {'lang': 'ja' if regions else 'none', 'regions': regions}
            if 'summary' in (schema.get('properties') or {}) or not schema:
                answer['names'] = []
                answer['summary'] = 'Two people talk outside.'
            text = json.dumps(answer, ensure_ascii=False)
            tokens = max(1, round(sum(1.0 if ord(c) > 0x2e80 else 0.3 for c in text)))
            with LOCK:
                STATS['out_tokens'] += tokens
                STATS['src_fields'] += sum(1 for r in regions if 'src' in r)
            self.send_response(200)
            self.cors()
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Transfer-Encoding', 'chunked')
            self.end_headers()

            def chunk(obj):
                data = ('data: ' + json.dumps(obj, ensure_ascii=False) + '\r\n\r\n').encode()
                self.wfile.write(('%x\r\n' % len(data)).encode() + data + b'\r\n')
                self.wfile.flush()

            time.sleep(MODE['ttft'])
            step = 24
            per_char = tokens / max(1, len(text)) / max(1.0, MODE['tps'])
            for i in range(0, len(text), step):
                piece = text[i:i + step]
                chunk({'candidates': [{'content': {'parts': [{'text': piece}], 'role': 'model'}}]})
                time.sleep(per_char * len(piece))
            chunk({'candidates': [{'content': {'parts': [{'text': ''}], 'role': 'model'}, 'finishReason': 'STOP'}], 'usageMetadata': {'promptTokenCount': 1500, 'candidatesTokenCount': tokens, 'totalTokenCount': 1500 + tokens}})
            self.wfile.write(b'0\r\n\r\n')
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with LOCK:
                STATS['active'] -= 1


if __name__ == '__main__':
    load_pages()
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8787
    srv = ThreadingHTTPServer(('127.0.0.1', port), H)
    srv.daemon_threads = True
    print('mock gemini on', port, 'pages', list(PAGES), flush=True)
    srv.serve_forever()
