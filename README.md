# OCT Viewer (website version)


GitHub Pages address once deployed: [OCT Viewer](https://bharathampo.github.io/OCT-Viewer/).


## Run the local DICOM backend

PNG and JPEG previews run in your browser. For DICOM files, ZIPs, and folders, run the backend on the same computer as the browser. The Pages app sends those files to the loopback address on your computer for processing. The backend retains the current import in memory.

Install Python 3.12 or later, open a terminal in this folder, then run:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
OCT_PAGES_ORIGIN=https://bharathampo.github.io .venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --no-access-log
```

On Windows PowerShell, use `.venv\Scripts\python.exe` and set the origin with `$env:OCT_PAGES_ORIGIN = "https://bharathampo.github.io"` before starting the server. Keep the backend bound to `127.0.0.1`.

Then open the [viewer](https://bharathampo.github.io/OCT-Viewer/). If the browser asks for local network access, allow it. The page shows **Connected** in green while the backend is running.

To start the backend again later, open a terminal in this folder and run only the last command. On Windows, set the origin again first.

## Local development

With the backend running, install Node.js 22.12 or later, run `npm ci`, then run `npm run dev` and open [the local viewer](http://127.0.0.1:5173). Vite proxies requests to the local backend. The local viewer also works if your browser blocks the Pages frontend from accessing loopback. Run `npm run desktop` with the dev server running to open Electron.

```sh
npm run build
.venv/bin/python -m unittest discover -s backend
```

Keep patient data and clinical screenshots out of this folder. The viewer is intended for research use.
