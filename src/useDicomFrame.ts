import { useEffect, useRef, useState } from "react";

export function useDicomFrame(source: string | readonly string[], index: number) {
  const [display, setDisplay] = useState<{ url: string; index: number }>();
  const [error, setError] = useState("");
  const enqueue = useRef<(index: number) => void>(() => {});

  useEffect(() => {
    const controller = new AbortController();
    let requested: number | undefined;
    let completed: number | undefined;
    let busy = false;
    setDisplay(undefined);
    setError("");

    async function loadFrames() {
      busy = true;
      // Finish the current frame, then catch up to the latest requested position.
      while (!controller.signal.aborted && requested !== undefined && requested !== completed) {
        const frame = requested;
        let url: string | undefined;
        try {
          const response = await fetch(typeof source === "string" ? `${source}/${frame}` : source[frame], { signal: controller.signal });
          if (!response.ok) {
            const result = await response.json();
            throw new Error(result.detail ?? "Frame could not be loaded.");
          }
          url = URL.createObjectURL(await response.blob());
          const image = new Image();
          image.src = url;
          await image.decode();
          if (!controller.signal.aborted) {
            setDisplay({ url, index: frame });
            setError("");
            url = undefined;
          }
        } catch (failure) {
          if (!controller.signal.aborted && frame === requested) {
            setError(failure instanceof Error ? failure.message : "Frame could not be loaded.");
          }
        } finally {
          if (url) URL.revokeObjectURL(url);
        }
        completed = frame;
      }
      busy = false;
    }

    enqueue.current = (next) => {
      requested = next;
      if (!busy) void loadFrames();
    };
    return () => controller.abort();
  }, [source]);

  useEffect(() => { enqueue.current(index); }, [index, source]);
  useEffect(() => () => {
    if (display) URL.revokeObjectURL(display.url);
  }, [display]);

  return { display, error };
}
