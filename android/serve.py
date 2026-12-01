/* 本地预览服务器：把 android/ 目录通过 HTTP 提供出去，
   手机与电脑同一局域网时可直接用手机浏览器打开，测试 PWA 安装。

   用法：python android/serve.py [端口]
*/
from __future__ import annotations

import http.server
import socket
import sys
from functools import partial
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
    }

    def end_headers(self) -> None:
        # 开发预览时不缓存，避免改动后看到旧页面（Service Worker 会自行管理缓存）
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


def local_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"


def main() -> None:
    handler = partial(Handler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer(("0.0.0.0", PORT), handler) as httpd:
        print(f"我的时钟 · 本地预览")
        print(f"  电脑：http://127.0.0.1:{PORT}/web/index.html")
        print(f"  手机：http://{local_ip()}:{PORT}/web/index.html")
        print(f"  模拟手机外框：http://127.0.0.1:{PORT}/tests/phone.html")
        print("按 Ctrl+C 停止")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n已停止")


if __name__ == "__main__":
    main()
