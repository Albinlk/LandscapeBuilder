"""Static dev server that tells the browser not to cache, so edited JS modules always reload.

Usage: python serve.py [port] [--lan]   (default port 5173)

  --lan   Also accept connections from other devices on the local network, such as tablets in
          a workshop, and print the addresses to open on them. Use only on a network you trust:
          anyone on it can open the app while the server runs.
"""
import http.server
import socket
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def lan_addresses():
    """IPv4 addresses of this computer: the one its network traffic leaves from, then any others
    (often virtual adapters, such as WSL or Hyper-V, that tablets cannot reach)."""
    main = None
    try:
        # Connecting a UDP socket sends nothing; it only picks the outgoing interface.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            main = s.getsockname()[0]
    except OSError:
        pass
    others = set()
    try:
        others.update(a[4][0] for a in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET))
    except OSError:
        pass
    usable = lambda a: a and not a.startswith("127.") and not a.startswith("169.254.")
    return (main if usable(main) else None), sorted(a for a in others if usable(a) and a != main)


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    lan = "--lan" in sys.argv[1:]
    port = int(args[0]) if args else 5173
    host = "0.0.0.0" if lan else "127.0.0.1"
    sys.stdout.reconfigure(line_buffering=True)  # show the addresses at once, even when piped
    with http.server.ThreadingHTTPServer((host, port), NoCacheHandler) as httpd:
        print(f"Serving on http://localhost:{port}")
        if lan:
            main, others = lan_addresses()
            if main:
                print(f"On tablets and other devices: http://{main}:{port}")
            for a in others:
                print(f"  other address, if that one fails: http://{a}:{port}")
            if not main and not others:
                print("No network address found: is this computer connected to Wi-Fi?")
            print("Anyone on this network can open the app while this runs.")
            print("Windows may ask to let Python through the firewall: allow it on Private networks.")
            print("Plans and research data are stored per address, so keep using the same one.")
        httpd.serve_forever()
