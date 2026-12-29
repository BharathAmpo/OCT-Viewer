export async function folderUpload(files: File[], signal: AbortSignal) {
  const parts: BlobPart[] = [];
  let totalBytes = 0;
  const limit = 1024 ** 3;
  for (const file of files) {
    signal.throwIfAborted();
    if (file.size < 132) continue;
    const marker = new Uint8Array(await file.slice(128, 132).arrayBuffer());
    if (marker[0] !== 68 || marker[1] !== 73 || marker[2] !== 67 || marker[3] !== 77) continue;
    if (parts.length >= 10_000) throw new Error("Folder imports are limited to 5,000 DICOM files.");
    totalBytes += file.size + 4;
    if (totalBytes > limit) throw new Error("Folder uploads are limited to 1 GiB.");
    const size = new ArrayBuffer(4);
    new DataView(size).setUint32(0, file.size, true);
    parts.push(size, file);
  }
  if (!parts.length) throw new Error("No DICOM Part 10 files were found in this folder.");
  return new Blob(parts, { type: "application/octet-stream" });
}
