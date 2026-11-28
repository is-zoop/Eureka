import { remoteBody, remoteFailure, remoteJson } from "@/features/remote-access/server/http";
import { isRemoteDesktopRequest } from "@/features/remote-access/server/request";
import { RemoteAccessError, remoteAccessStore } from "@/features/remote-access/server/store";

export async function POST(request: Request) {
  try {
    const store = remoteAccessStore();
    if (!store || !isRemoteDesktopRequest(request)) throw new RemoteAccessError(403, "untrusted_request");
    const body = await remoteBody(request);
    switch (body.action) {
      case "status": break;
      case "configure": store.configure(body.origin); break;
      case "disable": store.disable(); break;
      case "start": {
        const qr = store.begin();
        return remoteJson({ status: store.status(), qr });
      }
      case "approve": store.decide(body.id, true); break;
      case "cancel": store.decide(body.id, false); break;
      case "revoke": store.revoke(body.id); break;
      default: throw new RemoteAccessError(400, "invalid_request");
    }
    return remoteJson({ status: store.status() });
  } catch (error) {
    return remoteFailure(error);
  }
}
