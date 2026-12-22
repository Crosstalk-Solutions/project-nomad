#!/usr/bin/env python3
"""Tests for which request targets the proxy forwards to Kiwix.

No Bergamot and no Kiwix, only a loopback socket, so this runs anywhere:

    python3 install/nomad-translate/test_proxy.py

Requests go over a raw socket because HTTP clients normalize the malformed
targets these checks depend on.
"""

import socket
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).parent))

import proxy  # noqa: E402

failures: list[str] = []


def check(name: str, got, want):
    if got != want:
        failures.append(f"{name}\n    expected: {want!r}\n    got:      {got!r}")


forwarded: list[str] = []


def fake_open(request, timeout=None):
    forwarded.append(request.full_url)
    return SimpleNamespace(status=200, headers={}, read=lambda: b"kiwix")


proxy._opener = SimpleNamespace(open=fake_open)
server = ThreadingHTTPServer(("127.0.0.1", 0), proxy.Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()


def send(target: str, method: str = "GET") -> tuple[int, str, list[str]]:
    """Status, raw response head, and the URLs forwarded upstream."""
    forwarded.clear()
    with socket.create_connection(server.server_address, timeout=10) as sock:
        sock.sendall(f"{method} {target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n".encode())
        with sock.makefile("rb") as stream:
            head = stream.read().split(b"\r\n\r\n")[0].decode("latin-1")
    return int(head.split()[1]), head, list(forwarded)


status, _, urls = send("/viewer?a=1")
check("normal path is forwarded", (status, urls), (200, [proxy.UPSTREAM + "/viewer?a=1"]))

for method in ("GET", "HEAD"):
    for target in ("@127.0.0.1:9999/health", "http://127.0.0.1:9999/", ".example.org/", "%40example.org/"):
        status, _, urls = send(target, method)
        check(f"{method} {target} is refused", (status, urls), (400, []))

# /nomad-lang used to redirect to its `to` parameter, which allowed an open
# redirect and response header injection. It must stay an ordinary Kiwix path.
for to in ("/%5Cexample.org", "/%09/example.org", "/x%0d%0aSet-Cookie:%20evil=1"):
    target = f"/nomad-lang?set=fr&to={to}"
    status, head, urls = send(target)
    check(f"{target} is forwarded", (status, urls), (200, [proxy.UPSTREAM + target]))
    check(f"{target} sets no Location", "location:" in head.lower(), False)
    check(f"{target} sets no cookie", "set-cookie:" in head.lower(), False)

server.shutdown()

if failures:
    print(f"FAIL: {len(failures)} of the checks above did not hold\n")
    for failure in failures:
        print(f"  {failure}\n")
    sys.exit(1)

print("ok: all proxy checks passed")
