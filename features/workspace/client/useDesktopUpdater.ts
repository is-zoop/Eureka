"use client";

import { useEffect, useSyncExternalStore } from "react";
import { desktopUpdateController } from "@/features/workspace/platform/desktop-update-controller";

export function useDesktopUpdater() {
  const view = useSyncExternalStore(desktopUpdateController.subscribe, desktopUpdateController.getSnapshot, desktopUpdateController.getServerSnapshot);
  useEffect(() => desktopUpdateController.connect(), []);
  return { ...view, run: desktopUpdateController.run, confirmInstall: desktopUpdateController.confirmInstall };
}
