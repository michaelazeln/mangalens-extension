"""Static test server with per-port behaviour.

  8801  reader pages (127.0.0.1); csp*.html get a strict Content-Security-Policy
  8802  page images with CORS headers (like a manga CDN)
  8803  reader pages on another origin (for iframe embedding)

Usage: python3 test/pages/serve.py
"""
import functools
import os
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))

CSP = {
    # an ordinary non-comic page with a policy like Google AI Studio's: no blob: workers, no inline styles
    'plain.html': "default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self'",
    # blob: and data: images are NOT allowed: our in-place swap must fall back to canvas overlays
    'csp.html': "default-src 'self' 'unsafe-inline'; img-src 'self' http://localhost:8802 http://127.0.0.1:8802; style-src 'self' 'unsafe-inline'",
}


class Handler(SimpleHTTPRequestHandler):
    cors = False

    def end_headers(self):
        name = os.path.basename(self.path.split('?')[0])
        if self.cors:
            self.send_header('Access-Control-Allow-Origin', '*')
        if name in CSP:
            self.send_header('Content-Security-Policy', CSP[name])
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, *args):
        pass


def serve(port, directory, cors=False):
    h = functools.partial(type('H', (Handler,), {'cors': cors}), directory=directory)
    srv = ThreadingHTTPServer(('127.0.0.1', port), h)
    srv.daemon_threads = True
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv


if __name__ == '__main__':
    serve(8801, HERE)
    serve(8802, os.path.join(HERE, 'assets'), cors=True)
    serve(8803, HERE)
    print('serving 8801/8802/8803', flush=True)
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        sys.exit(0)
