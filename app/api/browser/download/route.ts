import { browserAccess } from "@/server/browser/browser-access";
import { cancelBrowserDownload, takeBrowserDownload } from "@/server/browser/browser-runtime";
import { isApiRequestOriginAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

async function accessDownload(request: Request) {
  if (!isApiRequestOriginAllowed(request)) throw new Error("Invalid request origin");
  const { searchParams } = new URL(request.url);
  const access = await browserAccess(searchParams.get("sessionId"));
  return { ...access, id: searchParams.get("id") ?? "" };
}

export async function GET(request: Request) {
  try {
    const { owner, sessionId, id } = await accessDownload(request);
    const file = await takeBrowserDownload(owner, sessionId, id, request.signal);
    if (!file) return new Response(null, { status: 404, headers });
    const filename = encodeURIComponent(file.filename).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
    return new Response(file.stream, { headers: {
      ...headers,
      "Content-Type": "application/octet-stream",
      "Content-Security-Policy": "sandbox",
      "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
    } });
  } catch {
    return new Response(null, { status: 403, headers });
  }
}

export async function DELETE(request: Request) {
  try {
    const { owner, sessionId, id } = await accessDownload(request);
    return new Response(null, { status: cancelBrowserDownload(owner, sessionId, id) ? 204 : 404, headers });
  } catch {
    return new Response(null, { status: 403, headers });
  }
}
