"""Run the test server in-process, on its own free port and disposable SQLite file."""

import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import uvicorn

from backend.main import create_app


def run():
    if not Path("dist/index.html").exists():
        raise SystemExit("Build the app with npm run build before browser testing.")
    os.environ.pop("OPENAI_API_KEY", None)
    with tempfile.TemporaryDirectory() as root, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        app = create_app(f"sqlite:///{Path(root).as_posix()}/browser.sqlite3")
        os.environ["VERITY_TEST_SERVER"] = f"http://127.0.0.1:{sock.getsockname()[1]}"
        server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
        worker = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        worker.start()
        try:
            for _ in range(200):
                if server.started:
                    break
                time.sleep(0.05)
            else:
                raise RuntimeError("Test server could not start.")
            args = [sys.argv[1], "node_modules/@playwright/test/cli.js", "test", *sys.argv[2:]]
            return subprocess.run(args, check=False).returncode
        finally:
            server.should_exit = True
            worker.join(timeout=10)


if __name__ == "__main__":
    sys.exit(run())
