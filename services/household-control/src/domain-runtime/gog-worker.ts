// The Gateway packages TypeScript modules into its plugin generation. Carry the worker with that generation.
export const gogWorker = String.raw`
import http.client
import http.server
import os
import socket
import subprocess
import sys
import threading


class Relay(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def forward(self):
        upstream = http.client.HTTPConnection("localhost")
        try:
            upstream.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            upstream.sock.connect("/relay/socket")
            length = int(self.headers.get("content-length", 0))
            if length < 0 or self.headers.get("transfer-encoding"):
                self.send_error(411)
                return
            headers = {k: self.headers[k] for k in ("Content-Type", "X-Forwarded-Host", "If-Match", "If-None-Match") if self.headers.get(k)}
            upstream.request(self.command, self.path, self.rfile.read(length) if length else None, headers)
            reply = upstream.getresponse()
            data = reply.read()
            self.send_response(reply.status)
            for k in ("Content-Type", "ETag"):
                if reply.getheader(k):
                    self.send_header(k, reply.getheader(k))
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        finally:
            upstream.close()

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = forward


with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Relay) as relay:
    thread = threading.Thread(target=relay.serve_forever, daemon=True)
    thread.start()
    os.environ["GOG_GOOGLE_API_BASE_URL"] = "http://127.0.0.1:" + str(relay.server_port)
    os.environ["GOG_DISCOVERY_BASE_URL"] = os.environ["GOG_GOOGLE_API_BASE_URL"] + "/discovery/v1"
    os.environ["GOG_GMAIL_NO_SEND"] = "1"
    try:
        code = subprocess.run(["/gog", "--json", "--no-input", "--gmail-no-send", *sys.argv[1:]], stdin=subprocess.DEVNULL).returncode
    finally:
        relay.shutdown()
        thread.join()
sys.exit(code)
`;
