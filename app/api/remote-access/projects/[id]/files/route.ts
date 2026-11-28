import type { NextRequest } from "next/server";
import { remoteFailure, remoteJson, requireDevice } from "@/features/remote-access/server/http";
import { getRemoteProject } from "@/features/remote-access/server/projects";
import { listProjectFiles, previewProjectFile } from "@/features/remote-access/server/files";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { assertDevice } = requireDevice(request);
    const project = await getRemoteProject((await params).id);
    const relative = request.nextUrl.searchParams.get("path") ?? "";
    assertDevice();
    if (request.nextUrl.searchParams.get("view") !== "1") {
      const entries = await listProjectFiles(project.root, relative);
      assertDevice();
      return remoteJson({ entries });
    }
    const file = await previewProjectFile(project.root, relative);
    assertDevice();
    if (!file.mime) return remoteJson({ text: file.text });
    return new Response(file.content, { headers: {
      "Content-Type": file.mime,
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    return remoteFailure(error);
  }
}
