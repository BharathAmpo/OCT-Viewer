"""Start the packaged backend and open the Pages viewer after startup."""

import argparse
import os
import threading
import webbrowser

import uvicorn

PAGES_ORIGIN = "https://bharathampo.github.io"
PAGES_SITE = PAGES_ORIGIN + "/OCT-Viewer/"


def main():
    parser = argparse.ArgumentParser(description="Start the local OCT Viewer backend.")
    parser.add_argument("--no-browser", action="store_true", help="Start without opening GitHub Pages.")
    options = parser.parse_args()
    os.environ["OCT_PAGES_ORIGIN"] = PAGES_ORIGIN

    from backend.main import app

    server = uvicorn.Server(uvicorn.Config(
        app, host="127.0.0.1", port=8000, access_log=False,
        loop="asyncio", http="h11", ws="none",
    ))
    stopped = threading.Event()

    def open_viewer():
        while not stopped.wait(0.2):
            if server.started:
                webbrowser.open(PAGES_SITE)
                return

    print(f"OCT Viewer: {PAGES_SITE}", flush=True)
    print("Keep this window open while viewing DICOMs. Press Ctrl+C to stop.", flush=True)
    if not options.no_browser:
        threading.Thread(target=open_viewer, daemon=True).start()
    try:
        server.run()
    finally:
        stopped.set()


if __name__ == "__main__":
    main()
