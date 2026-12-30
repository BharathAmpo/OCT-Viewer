import { useCallback, useEffect, useRef, useState } from "react";

const SETUP_URL = "https://github.com/BharathAmpo/OCT-Viewer#run-the-local-dicom-backend";
const CHECK_EVERY_MS = 5000;

type State = "checking" | "connected" | "ask" | "blocked" | "refused" | "missing";

const hints: Record<Exclude<State, "connected">, string> = {
  checking: "Checking…",
  ask: "Start it, then press Connect.",
  blocked: "Your browser is blocking the connection. Allow local network access in this site's settings.",
  refused: "One is running but does not accept this site. Restart it with the command in the README.",
  missing: "No answer from this computer. Check that the backend is running here, then press Connect and choose Allow. Safari is not supported.",
};

async function permission(): Promise<PermissionState | undefined> {
  for (const name of ["loopback-network", "local-network-access"]) {
    try {
      return (await navigator.permissions.query({ name: name as PermissionName })).state;
    } catch { /* This browser does not know the permission. */ }
  }
  return undefined;
}

async function probe(origin: string): Promise<State> {
  const url = `${origin}/api/v1/health`;
  const options = () => ({ cache: "no-store" as const, signal: AbortSignal.timeout(30_000) });
  try {
    return (await fetch(url, options())).ok ? "connected" : "missing";
  } catch {
    if (await permission() === "denied") return "blocked";
  }
  try {
    // An opaque reply means something is listening but does not allow this site.
    await fetch(url, { ...options(), mode: "no-cors" });
    return "refused";
  } catch {
    return "missing";
  }
}

export function BackendStatus({ origin }: { origin: string }) {
  const [state, setState] = useState<State>("checking");
  const busy = useRef(false);
  const connected = useRef(false);
  const check = useCallback(async (clicked: boolean) => {
    if (busy.current) return;
    busy.current = true;
    try {
      // Only a click may open the browser's permission prompt. After a connection has worked,
      // checking again opens none, even in browsers that still report the permission as unanswered.
      if (!clicked && !connected.current && await permission() === "prompt") {
        // Keep showing how the last attempt ended.
        setState((shown) => shown === "checking" ? "ask" : shown);
        return;
      }
      if (clicked) setState("checking");
      const result = await probe(origin);
      connected.current = result === "connected";
      setState(result);
    } finally {
      busy.current = false;
    }
  }, [origin]);

  useEffect(() => {
    const refresh = () => { if (!document.hidden) void check(false); };
    refresh();
    const timer = window.setInterval(refresh, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [check]);

  return <p role="status" className="backend-status">
    {state === "connected" ? <span className="backend-connected">Connected</span> : <>
      DICOM needs the <a href={SETUP_URL}>local backend</a>. {hints[state]}{" "}
      {state !== "checking" && <button type="button" onClick={() => void check(true)}>Connect</button>}
    </>}
  </p>;
}
