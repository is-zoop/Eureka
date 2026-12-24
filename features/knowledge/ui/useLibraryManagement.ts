import { useEffect, useMemo, useState } from "react";
import { haze, type KnowledgeDocument, type Library, type KnowledgeInfo } from "../client/haze";
import { basePath, knowledgeError, publicationState, readMembers, type Member, type Publication, type ShareView } from "../client/management";

export function useLibraryManagement(account: string, library: Library, info: KnowledgeInfo, docs?: KnowledgeDocument[]) {
  const owner = library.document_access === "owner";
  const publish = owner && library.can_manage_publication && info.permissions.can_manage_publication;
  const share = owner && library.can_share && info.permissions.can_share;
  const path = basePath(library.id);
  const [pub, setPub] = useState<Publication>();
  const [members, setMembers] = useState<Member[]>();
  const [pubError, setPubError] = useState("");
  const [shareError, setShareError] = useState("");
  const [revision, reload] = useState(0);
  const [checked, setChecked] = useState<number[]>([]);
  const [filter, setFilter] = useState("allDocs");
  const [review, setReview] = useState<{ ids?: number[] }>();
  const [sharing, setSharing] = useState<ShareView>();
  const [notice, setNotice] = useState("");
  const docKey = docs?.map(d => [d.id, d.revision, d.status].join(":")).join(",");
  useEffect(() => {
    if (!publish && !share) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    if (publish) {
      haze<Publication>(path + "/publication", account, { signal }).then(({ data }) => {
        if (!signal.aborted) { setPub(data); setPubError(""); }
      }).catch(cause => {
        if (!signal.aborted) { setPub(undefined); setPubError(knowledgeError(cause)); }
      });
    }
    async function load() {
      try {
        const rows = await readMembers(path + "/shares", account, signal);
        if (signal.aborted) return;
        setMembers(rows);
        setShareError("");
        const expiry = rows.reduce((first, m) => m.status === "active" && m.expires_at
          ? Math.min(first, Date.parse(m.expires_at)) : first, Infinity);
        if (Number.isFinite(expiry)) timer = setTimeout(load, Math.min(2147483647, Math.max(1000, expiry - Date.now() + 100)));
      } catch (cause) {
        if (!signal.aborted) { setMembers(undefined); setShareError(knowledgeError(cause)); }
      }
    }
    if (share) void load();
    const focus = () => reload(n => n + 1);
    window.addEventListener("focus", focus);
    return () => { controller.abort(); clearTimeout(timer); window.removeEventListener("focus", focus); };
  }, [account, path, docKey, publish, share, revision]);

  const state = useMemo(() => pub && publicationState(pub), [pub]);
  const counts = useMemo(() => {
    let whole = 0, total = 0;
    const perDoc = new Map<number, number>();
    for (const row of members ?? []) {
      if (row.status !== "active") continue;
      total++;
      if (row.scope === "all") whole++;
      else for (const id of row.document_ids) perDoc.set(id, (perDoc.get(id) ?? 0) + 1);
    }
    return { total, forDoc: (id: number) => whole + (perDoc.get(id) ?? 0) };
  }, [members]);

  const selected = docs?.filter(d => checked.includes(d.id) && d.status !== "revoked") ?? [];
  const ready = selected.filter(d => d.status === "success").map(d => d.id);
  function refresh(message = "") {
    setChecked([]);
    setNotice(message);
    reload(n => n + 1);
  }
  return { publish, share, pub, state, counts, members, filter, setFilter, checked, setChecked, selected, ready,
    review, setReview, sharing, setSharing, notice, refresh, error: pubError || shareError };
}
