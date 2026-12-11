# MOCK of Google's auth_tokens endpoint — for testing request shape only. NOT the real Gemini API.
import json, http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        n=int(self.headers.get('Content-Length',0)); body=self.rfile.read(n)
        json.dump({"path":self.path,"key_header":self.headers.get('x-goog-api-key'),"body":json.loads(body)}, open('/tmp/aura2test/last_token_req.json','w'), indent=1)
        out=json.dumps({"name":"auth_tokens/MOCK_EPHEMERAL_TOKEN"}).encode()
        self.send_response(200); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(out))); self.end_headers(); self.wfile.write(out)
    def log_message(self,*a): pass
http.server.ThreadingHTTPServer(('127.0.0.1',8097),H).serve_forever()
