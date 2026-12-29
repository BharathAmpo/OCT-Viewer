# Architecture

The browser and Electron development window share one React/TypeScript frontend. The Vite development server proxies the versioned API to a loopback FastAPI service. Electron loads the local Vite server with renderer sandboxing and context isolation. PyDICOM supplies the first format adapter. The API uses Pydantic to validate the acquisition summary. PNG/JPEG previews use browser object URLs and release them when the selection changes.

## Acquisition model

The initial contract returns frame count, width, height, the DICOM modality code, top-level or shared functional-group spatial fields, transfer syntax and a count of private header elements. Null means unavailable at the supported tag locations. The DICOM adapter uses standard fields across manufacturers. ZIP members are read in memory without extracting paths to disk. Row and column spacing preserve DICOM ordering. Slice thickness and spacing between slices are distinct recorded values. Per-frame position, orientation, geometry consistency and scan classification require separate validation before enabling physical reconstruction.

Future adapters should emit the same acquisition model with source provenance, modality, laterality, per-frame geometry, associated images and capability flags. Raster, radial and uncalibrated stacks need distinct geometry decisions. VTK.js consumes a validated volume or sparse planes in a later phase.

## Privacy and originals

The prototype reads user-selected files and holds DICOM uploads in memory. The summary contains only selected technical fields and the capture date and time. Source files are opened read-only through the user file picker. Local servers bind to loopback. This development setup assumes a trusted local machine. Packaged desktop builds require an authenticated renderer-to-backend channel, and hosted builds require authentication, authorization and transport protection before deployment.

De-identification will create a derived export. Its design needs a documented confidentiality profile, recursive handling of identifiers and reference UIDs, geometry-preservation checks, and a workflow to review identifiers embedded in the pixels.

## DICOM frame previews

The loopback service retains one in-memory import. Each request decodes one indexed frame through PyDICOM and encodes a display-only PNG. The frontend coalesces rapid navigation requests, cancels superseded fetches and releases preview object URLs. Frame responses disable browser caching. The viewport uses recorded row and column spacing for calibrated OCT display. Other images and OCT images without spacing use the original pixel aspect ratio.


## OCT volume previews

The backend validates parallel geometry and sorts B-scans by recorded location. It uses DICOM patient-space positions when complete, otherwise standard linear ophthalmic frame locations linked by SOP Instance UID to a calibrated reference image in the import. The latter estimates cross-scan distances from the reference coordinates. The preview keeps the recorded in-plane field of view, limits sampling to 384 rows and columns, and interpolates irregular scan positions onto a regular grid after checking for gaps. Slice thickness is stored independently. The renderer loads Three.js on demand and displays the byte grid as a WebGL 2 maximum-intensity projection or an orthogonal plane.
