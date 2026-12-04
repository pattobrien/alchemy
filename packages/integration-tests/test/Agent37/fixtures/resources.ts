import * as Agent37 from "@alchemy.run/agent37";

/** The declared sandbox the Worker reaches through `ConnectSandbox`. */
export const BindingsBox = Agent37.Sandbox("BindingsBox", {});

/** The name the Worker gives the sandbox it creates through `CreateSandbox`. */
export const CREATED_NAME = "alchemy-bindings-created";

/** The port the echo server listens on inside the sandbox. */
export const ECHO_PORT = 8080;

export const REDIRECT_PORT = 8081;

export const REDIRECT_TARGET = "https://example.com/agent37-key";

/** `seq` lines a background command prints, each stream past one poll's piece. */
export const STDOUT_LINES = 60_000;
export const STDERR_LINES = 40_000;

/**
 * Answers `/redirect` with a 302 to another origin, and every other request
 * with 201 and what it received: method, path, query, headers and body.
 */
export const ECHO_SERVER = `
import http.server, json, sys, urllib.parse

class Echo(http.server.BaseHTTPRequestHandler):
    def echo(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path == "/redirect":
            self.send_response(302)
            self.send_header("location", "${REDIRECT_TARGET}")
            self.send_header("content-length", "0")
            self.end_headers()
            return
        length = int(self.headers.get("content-length") or 0)
        out = json.dumps({
            "method": self.command,
            "path": url.path,
            "query": dict(urllib.parse.parse_qsl(url.query)),
            "headers": {k.lower(): v for k, v in self.headers.items()},
            "body": self.rfile.read(length).decode(),
        }).encode()
        self.send_response(201)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_GET = do_POST = echo

http.server.ThreadingHTTPServer(("0.0.0.0", int(sys.argv[1])), Echo).serve_forever()
`;

/** 700 KiB: two write requests and three read requests. */
export const LARGE_SIZE = 700 * 1024;

/** A deterministic payload with every byte value. */
export const largePayload = () => {
  const bytes = new Uint8Array(LARGE_SIZE);
  for (let i = 0; i < LARGE_SIZE; i++) bytes[i] = (i * 31 + (i >> 8)) & 0xff;
  return bytes;
};

/** Every byte value once, NUL and invalid UTF-8 included. */
export const binaryPayload = () => Uint8Array.from({ length: 256 }, (_, i) => i);
