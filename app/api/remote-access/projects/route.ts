import type { NextRequest } from "next/server";
import { remoteFailure, remoteJson, requireDevice } from "@/features/remote-access/server/http";
import { listRemoteProjects } from "@/features/remote-access/server/projects";

export async function GET(request: NextRequest) {
  try {
    const { assertDevice } = requireDevice(request);
    const projects = await listRemoteProjects();
    assertDevice();
    return remoteJson({ projects });
  } catch (error) {
    return remoteFailure(error);
  }
}
