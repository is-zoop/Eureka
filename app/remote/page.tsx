import type { Metadata } from "next";
import { RemoteWorkspace } from "@/features/remote-access/ui/RemoteWorkspace";

export const metadata: Metadata = {
  title: "Eureka · Remote",
  referrer: "same-origin",
  robots: { index: false, follow: false },
};

export default function RemotePage() {
  return <RemoteWorkspace />;
}
