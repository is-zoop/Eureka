"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

const DesktopPetVisibility = createContext<boolean | null>(null);

export function DesktopPetVisibilityProvider({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState<boolean | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let receivedUpdate = false;
    let unlisten: (() => void) | undefined;

    void listen<boolean>("desktop-pet-visibility", ({ payload }) => {
      if (disposed || typeof payload !== "boolean") return;
      receivedUpdate = true;
      setVisible(payload);
    }, { target: { kind: "Webview", label: "eureka-content" } }).then(async (stop) => {
      if (disposed) { stop(); return; }
      unlisten = stop;
      const initial = await invoke<boolean>("desktop_pet_visibility");
      if (!disposed && !receivedUpdate) setVisible(initial);
    }).catch(() => {
      // A development webview can briefly run newer web code than its host.
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    const stream = new EventSource("/api/agent/running/events");
    let running = false;
    const publish = (completed = false) => {
      void invoke("desktop_pet_activity", { running, completed }).catch(() => {});
    };
    stream.onmessage = (event) => {
      try {
        const snapshot = JSON.parse(event.data);
        if (snapshot.type === "running" && Array.isArray(snapshot.runningSessionIds)) {
          running = snapshot.runningSessionIds.length > 0;
          publish();
        }
      } catch { /* Wait for the next valid snapshot. */ }
    };
    stream.onerror = () => { running = false; publish(); };
    stream.addEventListener("completion", () => publish(true));
    return () => {
      stream.close();
      running = false;
      publish();
    };
  }, [visible]);

  return <DesktopPetVisibility.Provider value={visible}>{children}</DesktopPetVisibility.Provider>;
}

export function useDesktopPetVisibility() {
  return useContext(DesktopPetVisibility);
}

export async function setDesktopPetVisibility(visible: boolean) {
  await invoke("desktop_pet_visibility", { visible });
}
