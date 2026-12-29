import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { folderUpload } from "./folderImport";
import { DicomViewer } from "./DicomViewer";
import { SaveImage, type CaptureView } from "./SaveImage";
import { BackendStatus } from "./BackendStatus";
import "./style.css";

const apiOrigin = import.meta.env.VITE_API_ORIGIN || "";
const apiUrl = (path: string) => `${apiOrigin}${path}`;

const MriMpr = lazy(() => import("./MriMpr"));
const VolumeViewer = lazy(() => import("./VolumeViewer"));

interface SeriesGroup { label: string; images: number[]; }

interface PatientGroup { label: string; images: number[]; raw_records?: number[]; patient_name?: string | null; }

interface Acquisition {
  format: "DICOM";
  dimensions: { width: number; height: number; frames: number };
  modality_code: string | null;
  captured_at?: string | null;
  eye?: "OD" | "OS" | "OU" | null;
  row_spacing_mm: number | null;
  column_spacing_mm: number | null;
  slice_thickness_mm: number | null;
  spacing_between_slices_mm: number | null;
  transfer_syntax: string | null;
  private_element_count: number;
  recovered_frames?: boolean;
  pixel_preview_unavailable?: boolean;
  jpeg2000_preview?: boolean;
  zeiss_oct?: boolean;
}

const eyeLabels = { OD: "OD (right eye)", OS: "OS (left eye)", OU: "OU (both eyes)" };

function imageName(modality: string | null) {
  if (modality === "OPT") return "OCT B-scan";
  if (modality === "OP") return "Ophthalmic photograph";
  return modality ? `DICOM image (${modality})` : "DICOM image";
}

function micrometers(value: number | null) {
  return value === null ? "Unavailable" : `${Number((value * 1000).toFixed(3))} µm`;
}

function App() {
  const [file, setFile] = useState<File>();
  const [folder, setFolder] = useState<File[]>();
  const [seriesGroups, setSeriesGroups] = useState<SeriesGroup[]>([]);
  const [seriesFilter, setSeriesFilter] = useState(-1);
  const [seriesFrame, setSeriesFrame] = useState(0);
  const [showMpr, setShowMpr] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [scans, setScans] = useState<Acquisition[]>([]);
  const [importId, setImportId] = useState<string>();
  const [rawRecords, setRawRecords] = useState<Record<string, string>[]>([]);
  const [patientGroups, setPatientGroups] = useState<PatientGroup[]>([]);
  const [groupByPatient, setGroupByPatient] = useState(false);
  const [useMetadata, setUseMetadata] = useState(true);
  const showGroups = useMetadata && groupByPatient;
  const [patientFilter, setPatientFilter] = useState(-1);
  const [selected, setSelected] = useState(0);
  const [view3d, setView3d] = useState(false);
  const [showFundus, setShowFundus] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [volumeToolbar, setVolumeToolbar] = useState<HTMLDivElement | null>(null);
  const viewer = useRef<HTMLElement>(null);
  const capture = useRef<CaptureView>(null);
  const focused = fullscreen || focusMode;
  const scan = scans[selected];
  const rawRecord = rawRecords[selected - scans.length];
  const recordCount = scans.length + rawRecords.length;
  const [status, setStatus] = useState("");

  useEffect(() => {
    setPreview(undefined);
    setScans([]);
    setSeriesGroups([]);
    setSeriesFilter(-1);
    setSeriesFrame(0);
    setShowMpr(false);
    setPatientGroups([]);
    setRawRecords([]);
    setPatientFilter(-1);
    setImportId(undefined);
    setSelected(0);
    setView3d(false);
    setShowFundus(false);
    setStatus("");
    if (!file && !folder) return;
    if (file && ["image/png", "image/jpeg"].includes(file.type)) {
      const url = URL.createObjectURL(file);
      setPreview(url);
      return () => URL.revokeObjectURL(url);
    }
    const controller = new AbortController();
    setStatus(folder ? "Finding DICOM files in the folder…" : "Reading acquisition headers…");
    void (async () => {
      try {
        const body = folder ? await folderUpload(folder, controller.signal) : file;
        controller.signal.throwIfAborted();
        if (folder) setStatus("Reading acquisition headers…");
        const response = await fetch(apiUrl(folder ? "/api/v1/import?folder=true" : "/api/v1/import"), {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body,
          signal: controller.signal,
        });
        if (!response.headers.get("Content-Type")?.includes("application/json")) {
          throw new Error("The local imaging service is unavailable.");
        }
        const result = await response.json();
        if (!response.ok) throw new Error(result.detail ?? "DICOM inspection failed.");
        if (!controller.signal.aborted) {
          setScans(result.acquisitions);
          setSeriesGroups(result.series_groups ?? []);
          if (result.series_groups?.length) {
            setSeriesFilter(0);
            setSelected(result.series_groups[0].images[0]);
          }
          setImportId(result.id);
          setPatientGroups(result.patient_groups ?? []);
          setRawRecords(result.raw_records ?? []);
          setStatus(result.skipped_images ? `Skipped ${result.skipped_images} DICOM entries with unreadable or unsupported image headers.` : "");
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setStatus(apiOrigin && error instanceof TypeError
            ? "This file could not be sent to the local backend."
            : error instanceof Error ? error.message : "DICOM inspection failed.");
        }
      }
    })();
    return () => controller.abort();
  }, [file, folder]);

  useEffect(() => {
    const syncFullscreen = () => setFullscreen(
      viewer.current !== null && document.fullscreenElement === viewer.current,
    );
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncFullscreen);
  }, []);

  useEffect(() => {
    if (!focusMode) return;
    const exitOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFocusMode(false);
    };
    window.addEventListener("keydown", exitOnEscape);
    return () => window.removeEventListener("keydown", exitOnEscape);
  }, [focusMode]);

  async function toggleFullscreen() {
    if (fullscreen) {
      await document.exitFullscreen();
    } else if (focusMode) {
      setFocusMode(false);
    } else if (viewer.current?.requestFullscreen) {
      try {
        await viewer.current.requestFullscreen();
      } catch {
        setFocusMode(true);
      }
    } else {
      setFocusMode(true);
    }
  }

  const isOct = scan?.modality_code === "OPT";
  // Zeiss exports can lack a usable modality, but the backend identifies their OCT B-scans.
  const hasOctGeometry = isOct || Boolean(scan?.zeiss_oct);
  const canViewVolume = isOct || Boolean(scan?.jpeg2000_preview && scan.dimensions.frames > 2);
  const rowSpacing = scan?.row_spacing_mm;
  const columnSpacing = scan?.column_spacing_mm;
  const physicalAspect = scan && hasOctGeometry && rowSpacing && columnSpacing
    && rowSpacing > 0 && columnSpacing > 0
    ? (scan.dimensions.width * columnSpacing) / (scan.dimensions.height * rowSpacing)
    : undefined;
  function selectImage(index: number) {
    setSelected(index);
    setSeriesFrame(0);
    setView3d(false);
    setShowFundus(false);
  }

  const selectedSeries = seriesGroups[seriesFilter];
  const seriesSlices = useMemo(() => selectedSeries?.images.flatMap((image) =>
    Array.from({ length: scans[image].dimensions.frames }, (_, frame) => ({ image, frame }))
  ), [selectedSeries, scans]);
  const seriesSources = useMemo(() => seriesSlices?.map(({ image, frame }) =>
    apiUrl(`/api/v1/import/${importId}/images/${image}/frames/${frame}`)
  ), [seriesSlices, importId]);
  const sliceIndex = seriesSlices?.findIndex(({ image, frame }) => image === selected && frame === seriesFrame) ?? -1;

  function selectSlice(index: number) {
    const slice = seriesSlices?.[index];
    if (!slice) return;
    setSelected(slice.image);
    setSeriesFrame(slice.frame);
  }
  const filename = folder?.[0]?.webkitRelativePath.split("/")[0] ?? file?.name;
  const selectedPatient = showGroups ? patientGroups[patientFilter] : undefined;
  const visibleRawRecords = selectedPatient ? selectedPatient.raw_records ?? [] : rawRecords.map((_, index) => index);
  const patientNames = new Map<string, number>();
  for (const group of patientGroups) {
    if (!group.patient_name) continue;
    const name = group.patient_name.toLocaleLowerCase();
    patientNames.set(name, (patientNames.get(name) ?? 0) + 1);
  }

  function patientLabel(group: PatientGroup) {
    if (!group.patient_name) return group.label;
    return patientNames.get(group.patient_name.toLocaleLowerCase()) === 1
      ? group.patient_name : `${group.patient_name} · ${group.label}`;
  }

  const patientOptions = patientGroups.map((group, index) => ({ group, index, label: patientLabel(group) }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base", numeric: true }));

  function rawOption(index: number) {
    const number = scans.length + index;
    const recorded = useMetadata && rawRecords[index].Recorded;
    return <option key={number} value={number}>
      {number + 1}. Raw DICOM record{recorded ? ` · recorded ${recorded}` : ""}
    </option>;
  }

  function imageOption(index: number) {
    const item = scans[index];
    const name = item.pixel_preview_unavailable ? `DICOM ${item.dimensions.frames > 1 ? "stack" : "image"} (preview unavailable)`
      : item.zeiss_oct ? (item.dimensions.frames > 1 ? "Zeiss OCT stack" : "Zeiss OCT image")
      : item.jpeg2000_preview ? (item.dimensions.frames > 2 ? "Recovered DICOM stack" : "JPEG 2000 image") : imageName(item.modality_code);
    return <option key={index} value={index}>
      {index + 1}. {name}{item.eye ? ` · ${eyeLabels[item.eye]}` : ""} · {item.dimensions.width} × {item.dimensions.height}
      {item.dimensions.frames > 1 ? ` · ${item.dimensions.frames} frames` : ""}
      {useMetadata && item.captured_at ? ` · ${item.captured_at}` : ""}
    </option>;
  }

  const fields = scan ? [
    ["Image dimensions", `${scan.dimensions.width} × ${scan.dimensions.height} px`],
    ["Frames", scan.recovered_frames ? `${scan.dimensions.frames} (recovered)` : scan.dimensions.frames],
    ["DICOM modality", scan.modality_code ?? "Unavailable"],
    [hasOctGeometry ? "Lateral pixel spacing (columns)" : "Column pixel spacing", micrometers(scan.column_spacing_mm)],
    [hasOctGeometry ? "Depth pixel spacing (rows)" : "Row pixel spacing", micrometers(scan.row_spacing_mm)],
    ["Recorded slice thickness", micrometers(scan.slice_thickness_mm)],
    [hasOctGeometry ? "Recorded B-scan spacing" : "Recorded spacing between slices",
      scan.spacing_between_slices_mm === null ? "Unavailable in the fields read" : micrometers(scan.spacing_between_slices_mm)],
    ["Transfer syntax UID", scan.transfer_syntax ?? "Unavailable"],
    ["Private elements in header", scan.private_element_count],
  ] : [];
  const hasRecordMenu = recordCount > 1 && !(selectedSeries && showMpr);

  return (
    <>
      <header className="workspace-header" hidden={focused}>
        <div><h1>OCT Viewer</h1><span>Local research workspace</span></div>
        <div className="header-file-picker">
          <div className="header-file-row">
            <span id="source-filename" title={filename}>{filename ?? "No file selected"}</span>
            <input id="source" type="file" aria-labelledby="source-button"
              aria-describedby="source-filename source-formats"
              onChange={(event) => {
                const next = event.target.files?.[0];
                if (next) { setFolder(undefined); setFile(next); }
                event.target.value = "";
              }} />
            <label id="source-button" htmlFor="source">Choose file</label>
            <input id="source-folder" type="file" multiple {...{ webkitdirectory: "" }}
              onChange={(event) => {
                if (event.target.files?.length) {
                  setFile(undefined);
                  setFolder(Array.from(event.target.files));
                }
                event.target.value = "";
              }} />
            <label htmlFor="source-folder">Choose folder</label>
          </div>
          <p id="source-formats">PNG, JPEG, DICOM, DICOM ZIP, or folder</p>
          <p role="status">{status}</p>
          {apiOrigin && <BackendStatus origin={apiOrigin} />}
        </div>
      </header>
      <main>
        {preview && <section className="viewport">
          <img src={preview} alt="Selected acquisition" onError={() => setStatus("Could not decode this image.")} />
        </section>}
        {importId && !focused && <section className="archive-settings" aria-label="Archive settings">
          <div className="archive-picker">
            <div className="archive-filters">
              <label className="patient-group-toggle">
                <input type="checkbox" checked={useMetadata} onChange={(event) => {
                  const enabled = event.target.checked;
                  setUseMetadata(enabled);
                  if (!enabled) setPatientFilter(-1);
                }} />
                Use archive metadata
              </label>
              {seriesGroups.length > 0 && <label className="series-picker">
                MRI series
                <select value={seriesFilter} onChange={(event) => {
                  const index = Number(event.target.value);
                  setSeriesFilter(index);
                  setPatientFilter(-1);
                  if (index >= 0) selectImage(seriesGroups[index].images[0]);
                }}>
                  <option value={-1}>All records</option>
                  {seriesGroups.map((group, index) => <option key={index} value={index}>
                    {group.label} · {group.images.length} images
                  </option>)}
                </select>
              </label>}
              {useMetadata && patientGroups.length > 0 && <label className="patient-group-toggle">
                <input type="checkbox" checked={groupByPatient}
                  onChange={(event) => { setGroupByPatient(event.target.checked); setPatientFilter(-1); }} />
                Group by patient
              </label>}
              {showGroups && patientGroups.length > 0 && <select aria-label="Patient or study" aria-describedby={selectedPatient ? "patient-preview-count" : undefined}
                value={patientFilter} onChange={(event) => {
                  const next = Number(event.target.value);
                  setPatientFilter(next);
                  setSeriesFilter(-1);
                  const group = patientGroups[next];
                  if (group && !group.images.includes(selected)
                      && !group.raw_records?.includes(selected - scans.length)) {
                    const firstImage = group.images.find((index) => !scans[index].pixel_preview_unavailable) ?? group.images[0];
                    selectImage(firstImage ?? scans.length + (group.raw_records?.[0] ?? 0));
                  }
                }}>
                <option value={-1}>All patients</option>
                {patientOptions.map(({ group, index, label }) => <option key={group.label} value={index}>
                  {label}
                </option>)}
              </select>}
            </div>
            {hasRecordMenu && <label htmlFor="archive-image">Record in archive</label>}
          </div>
          <div className="archive-picker">
            <div className="archive-counts">
              <p>{recordCount} DICOM records · {scans.length} images · {rawRecords.length} raw records</p>
              {selectedPatient && <span id="patient-preview-count">
                {selectedPatient.images.filter((index) => !scans[index].pixel_preview_unavailable).length} of {selectedPatient.images.length} previews available · {visibleRawRecords.length} raw records
              </span>}
            </div>
            {hasRecordMenu && <select id="archive-image" value={selected} onChange={(event) => selectImage(Number(event.target.value))}>
              {selectedSeries ? selectedSeries.images.map(imageOption)
                : selectedPatient ? [...selectedPatient.images.map(imageOption), ...visibleRawRecords.map(rawOption)]
                : showGroups && patientGroups.length
                  ? patientOptions.map(({ group, label }) => <optgroup key={group.label} label={label}>
                    {group.images.map(imageOption)}
                    {(group.raw_records ?? []).map(rawOption)}
                  </optgroup>)
                  : [...scans.map((_, index) => imageOption(index)), ...rawRecords.map((_, index) => rawOption(index))]}
            </select>}
          </div>
        </section>}
        {importId && (scan || rawRecord) && <section ref={viewer} className={focusMode ? "viewer-focus" : undefined}>
          <div className={focused ? "acquisition-toolbar acquisition-toolbar-fullscreen" : "acquisition-toolbar"}>
            {scan && <div className="volume-toolbar">
              {selectedSeries && selectedSeries.images.length >= 3 && <>
                <button type="button" aria-pressed={!showMpr} onClick={() => setShowMpr(false)}>Slices</button>
                <button type="button" aria-pressed={showMpr} onClick={() => setShowMpr(true)}>Multi-plane</button>
              </>}
              {canViewVolume && scan.dimensions.frames > 1 && <>
                <button type="button" aria-pressed={!view3d} onClick={() => setView3d(false)}>2D B-scans</button>
                <button type="button" aria-pressed={view3d} onClick={() => {
                  setView3d(true);
                  setShowFundus(false);
                }}>3D volume</button>
              </>}
              {isOct && !view3d && <button type="button" aria-expanded={showFundus}
                aria-controls={showFundus ? "fundus-panel" : undefined}
                onClick={() => setShowFundus((shown) => !shown)}>
                {showFundus ? "Hide fundus" : "Show fundus"}
              </button>}
              {!(selectedSeries && showMpr) && !scan.pixel_preview_unavailable
                && <SaveImage capture={capture} name={`oct-image-${selected + 1}`} />}
              {focused && view3d && <div className="fullscreen-volume-controls" ref={setVolumeToolbar} />}
              <button type="button" className={focused ? "fullscreen-exit" : undefined}
                aria-pressed={focused} onClick={() => void toggleFullscreen()}>
                {focused ? "Exit full screen" : "Full screen"}
              </button>
            </div>}
          </div>
          {rawRecord && <>
            <h2>Raw DICOM record {selected + 1}</h2>
            <p>Raw data records have no standard image preview.</p>
            {useMetadata && <dl>
              {Object.entries(rawRecord).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>}
          </>}
          {selectedSeries && showMpr ? <Suspense fallback={<p role="status">Loading multi-plane viewer…</p>}>
            <MriMpr key={`${importId}/mpr/${seriesFilter}`} source={apiUrl(`/api/v1/import/${importId}/series/${seriesFilter}/mpr`)} />
          </Suspense> : seriesSources && sliceIndex >= 0 ? <DicomViewer
            key={`${importId}/series/${seriesFilter}`}
            source={seriesSources}
            count={seriesSources.length}
            navigation={{ index: sliceIndex, onChange: selectSlice }}
            imageControls
            capture={capture}
            label="MRI slice" />
          : scan && (view3d ? <Suspense fallback={<p role="status">Loading 3D viewer…</p>}>
            <VolumeViewer key={`${importId}/${selected}`} toolbar={focused ? volumeToolbar : null} capture={capture} source={apiUrl(`/api/v1/import/${importId}/images/${selected}/volume`)} />
          </Suspense> : scan.pixel_preview_unavailable ? <div className="viewport dicom-viewport">
            <p>Pixel preview unavailable. The stored pixel data could not be decoded. Acquisition information is below.</p>
          </div> : <DicomViewer key={`${importId}/${selected}`}
            source={apiUrl(`/api/v1/import/${importId}/images/${selected}/frames`)}
            count={scan.dimensions.frames}
            capture={capture}
            physicalAspect={physicalAspect}
            imageControls={isOct || scan.dimensions.frames > 1}
            fundus={isOct ? { source: apiUrl(`/api/v1/import/${importId}/images`), image: selected, open: showFundus, close: () => setShowFundus(false) } : undefined}
            label={imageName(scan.modality_code)} />)}
          {scan && !focused && <>
            <h2 className="acquisition-heading">Acquisition information</h2>
            <dl>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          </>}
        </section>}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
