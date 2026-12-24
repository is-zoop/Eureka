import { haze, KnowledgeError } from "./haze";

export type Publication = {
  number: number; snapshot: string | null; can_submit: boolean; has_reviewing: boolean;
  published_id: number | null; published_number: number | null;
  ready_document_ids: number[]; published_document_ids: number[]; published_exact_ids: number[];
  published_matched_ids: number[]; reviewing_document_ids: number[];
  documents: { id: number; title: string; revision: number }[];
  last: { status: string; number: number; comment: string | null } | null;
};
export type PublicationAction = "submit-review" | "withdraw-review" | "unpublish";
export type ShareUser = { id: number; name: string; member_no: string };
export type Member = ShareUser & {
  recipient_id: number; scope: "all" | "selected"; document_ids: number[];
  expires_at: string | null; status: "active" | "expired" | "disabled";
};
export type ShareView = { mode: "create"; ids: number[] } | { mode: "members"; documentId?: number };
export const knowledgeError = (e: unknown) => e instanceof KnowledgeError ? e.code : "unavailable";
export const basePath = (id: number) => "knowledge-bases/" + id;

export function publicationState(pub: Publication) {
  const ready = new Set(pub.ready_document_ids);
  const published = new Set(pub.published_matched_ids);
  const exact = new Set(pub.published_exact_ids);
  const reviewing = new Set(pub.reviewing_document_ids);
  return {
    status: (id: number) => reviewing.has(id) ? "reviewing" : published.has(id) ? "live" : "draft",
    earlier: (id: number) => published.has(id) && !exact.has(id),
    eligible: (id: number, action: PublicationAction) => action === "unpublish" ? published.has(id)
      : action === "withdraw-review" ? reviewing.has(id) : ready.has(id) && !published.has(id) && !reviewing.has(id),
  };
}

export function publicationChange(pub: Publication, action: PublicationAction, ids?: number[]) {
  const state = publicationState(pub);
  if (ids && (!ids.length || ids.length > 5000 || ids.some(id => !state.eligible(id, action)))) return;
  if (action === "submit-review") {
    if (!pub.can_submit || pub.has_reviewing || !pub.ready_document_ids.some(id => state.eligible(id, action))) return;
    if (ids) return { document_ids: ids, mode: "add" };
    if (pub.snapshot) return { snapshot: pub.snapshot };
  }
  if (action === "withdraw-review" && pub.has_reviewing) return ids ? { document_ids: ids } : {};
  if (action === "unpublish" && pub.published_id) {
    return { version_id: pub.published_id, ...(ids ? { document_ids: ids } : {}) };
  }
}

export async function readMembers(path: string, account: string, signal: AbortSignal) {
  const members: Member[] = [];
  let after = 0;
  for (;;) {
    const { data }: { data: { items: Member[]; next_after: number | null } } =
      await haze(path + "?after=" + after, account, { signal });
    members.push(...data.items);
    if (data.next_after === null) return members;
    if (!Number.isSafeInteger(data.next_after) || data.next_after <= after) throw new KnowledgeError("invalid");
    after = data.next_after;
  }
}

export function memberAccess(member: Member, documentId: number) {
  return member.status === "active" && (member.scope === "all" || member.document_ids.includes(documentId));
}

export function shareExpiry(period: string, date: string) {
  if (["forever", "7d", "30d"].includes(period)) return { period };
  if (period !== "custom" || !date) return;
  const until = new Date(date + "T23:59:59.999");
  if (until.getTime() > Date.now()) return { period, expires_at: until.toISOString() };
}

export function revokeMembers(members: Member[], documentId?: number) {
  if (!members.length || members.length > 500) return;
  if (documentId && members.some(m => m.scope === "all" || !memberAccess(m, documentId))) return;
  return { share_ids: members.map(m => m.id), ...(documentId ? { document_id: documentId } : {}) };
}
