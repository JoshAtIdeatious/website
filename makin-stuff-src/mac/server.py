#!/usr/bin/env python3
"""Tiny local server for Makin' Stuff. Opens the browser, and quits a few minutes after its tab closes."""
import http.server, os, socketserver, sys, threading, time, urllib.request, webbrowser

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "site")
PORTS = range(5191, 5200)          # a fixed first choice keeps the browser's autosave between launches
IDLE_SECONDS = 6 * 60              # background tabs only ping about once a minute, so be generous
last_seen = time.time()


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".wasm": "application/wasm", ".js": "text/javascript", ".mjs": "text/javascript"}

    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def do_GET(self):
        global last_seen
        last_seen = time.time()
        if self.path.startswith("/__forge"):
            body = b"forge"
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def end_headers(self):
        if self.path in ("/", "/index.html"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *a):
        pass


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def already_running(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/__forge", timeout=0.6) as r:
            return r.read() == b"forge"
    except Exception:
        return False


def main():
    for port in PORTS:
        if already_running(port):
            webbrowser.open(f"http://localhost:{port}/")
            return
        try:
            httpd = Server(("127.0.0.1", port), Handler)
        except OSError:
            continue
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        webbrowser.open(f"http://localhost:{port}/")
        while time.time() - last_seen < IDLE_SECONDS:
            time.sleep(5)
        httpd.shutdown()
        return
    sys.exit("No free port for Makin' Stuff")


if __name__ == "__main__":
    main()
