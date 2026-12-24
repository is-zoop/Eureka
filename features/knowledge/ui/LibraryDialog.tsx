"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/hooks/useI18n";
import { haze, KnowledgeError, type Library } from "../client/haze";

type BusinessCategory = { id: number; name: string };

export function LibraryDialog({ mode, library, account, onClose, onSaved }: {
  mode: "create" | "edit" | "delete"; library?: Library; account: string;
  onClose: () => void; onSaved: (id?: number) => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(mode === "create" ? "" : library?.name ?? "");
  const [description, setDescription] = useState(mode === "create" ? "" : library?.description ?? "");
  const [tags, setTags] = useState<string[] | null>(mode === "edit" ? null : []);
  const [tagsText, setTagsText] = useState("");
  const [initialCategoryId, setInitialCategoryId] = useState<number | null>(null);
  const [categoryValue, setCategoryValue] = useState("none");
  const [categories, setCategories] = useState<BusinessCategory[] | null>(null);
  const [categoriesFailed, setCategoriesFailed] = useState(false);
  const path = library ? "knowledge-bases/" + library.id : "knowledge-bases";

  const parsedTags = [...new Set(tagsText.split(/[,，]/).map(value => value.trim()).filter(Boolean))];
  const invalidTags = parsedTags.length > 30 || parsedTags.some(tag => Array.from(tag).length > 64);

  useEffect(() => {
    if (mode === "delete") return;
    const controller = new AbortController();
    const { signal } = controller;
    if (mode === "edit") {
      haze<{ tags: string[] | null; category_id?: number | null }>(path, account, { signal })
        .then(result => {
          if (signal.aborted) return;
          const loadedTags = result.data.tags ?? [];
          setTags(loadedTags);
          setTagsText(loadedTags.join(", "));
          const currentCategory = typeof result.data.category_id === "number" ? result.data.category_id : null;
          setInitialCategoryId(currentCategory);
          setCategoryValue(currentCategory ? String(currentCategory) : "none");
        })
        .catch(() => { if (!signal.aborted) setError("unavailable"); });
    }
    haze<BusinessCategory[]>("business-categories", account, { signal })
      .then(result => {
        if (signal.aborted) return;
        setCategories(Array.isArray(result.data) ? result.data : []);
        setCategoriesFailed(false);
      })
      .catch(() => {
        if (!signal.aborted) {
          setCategories(null);
          setCategoriesFailed(true);
        }
      });
    return () => controller.abort();
  }, [mode, path, account]);

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (busy || (mode !== "delete" && (!name.trim() || invalidTags || !tags))) return;
    setBusy(true);
    setError("");
    try {
      const parsedCategoryId = categoryValue !== "none" ? Number(categoryValue) : null;
      const categoryPatch = categories
        ? mode === "create"
          ? (parsedCategoryId ? { category_id: parsedCategoryId } : {})
          : (parsedCategoryId !== initialCategoryId ? { category_id: parsedCategoryId } : {})
        : {};
      const result = await haze<{ id: number } | null>(path, account, {
        method: mode === "delete" ? "DELETE" : library ? "PATCH" : "POST",
        body: mode === "delete" ? undefined : JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
          ...categoryPatch,
          ...(tagsText === tags?.join(", ") ? {} : { tags: parsedTags }),
        }),
      });
      onSaved(result.data?.id);
    } catch (cause) { setError(cause instanceof KnowledgeError ? cause.code : "unavailable"); }
    finally { setBusy(false); }
  }

  if (mode === "delete") {
    return (
      <AlertDialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
        <AlertDialogContent className="w-[min(24rem,calc(100vw-2rem))] p-5">
          <AlertDialogTitle className="text-left text-base">{t("kb.delete")}</AlertDialogTitle>
          <AlertDialogDescription className="mt-2 break-words text-left">
            {t("kb.confirm", { name: library?.name ?? "" })}
          </AlertDialogDescription>
          {error && <p role="alert" className="mt-2 text-xs text-[var(--danger)]">{t("kb." + error)}</p>}
          <div className="mt-5 flex items-center justify-end gap-2">
            <AlertDialogCancel disabled={busy} className="flex-none" onClick={onClose}>
              {t("kb.cancel")}
            </AlertDialogCancel>
            <Button variant="destructive" size="sm" disabled={busy} onClick={() => void save()}>
              {t("kb.deleteDocument")}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader className="border-b border-[var(--border)] px-6 py-4">
          <DialogTitle className="text-base font-bold text-[var(--text)]">{t("kb." + mode)}</DialogTitle>
        </DialogHeader>
        <form className="flex min-h-0 flex-col" onSubmit={event => { void save(event); }}>
          <DialogBody className="space-y-4 px-6 py-4 text-sm">
            <div className="space-y-1.5">
              <label htmlFor="kb-name" className="block text-xs font-semibold text-[var(--text)]">{t("kb.name")}</label>
              <Input id="kb-name" name="name" value={name} required maxLength={200} disabled={busy} onChange={event => setName(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="kb-description" className="block text-xs font-semibold text-[var(--text)]">{t("kb.description")}</label>
              <Textarea
                id="kb-description"
                name="description"
                rows={3}
                maxLength={16383}
                disabled={busy}
                value={description}
                onChange={event => setDescription(event.target.value)}
                className="text-xs"
              />
            </div>
            {categories && (
              <div className="space-y-1.5">
                <label htmlFor="kb-category" className="block text-xs font-semibold text-[var(--text)]">{t("kb.category")}</label>
                <Select value={categoryValue} disabled={busy} onValueChange={value => setCategoryValue(value ?? "none")}>
                  <SelectTrigger id="kb-category" className="h-9 bg-[var(--bg-panel)] text-xs">
                    <SelectValue>
                      {categoryValue === "none"
                        ? t("kb.noCategory")
                        : (categories.find(item => String(item.id) === categoryValue)?.name ?? t("kb.noCategory"))}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t("kb.noCategory")}</SelectItem>
                    {categories.map(item => (
                      <SelectItem key={item.id} value={String(item.id)}>{item.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {categoriesFailed && <p className="text-xs text-[var(--text-muted)]">{t("kb.categoryUnavailable")}</p>}
            {tags && (
              <div className="space-y-1.5">
                <label htmlFor="kb-tags" className="block text-xs font-semibold text-[var(--text)]">{t("kb.tags")}</label>
                <Input
                  id="kb-tags"
                  name="tags"
                  value={tagsText}
                  disabled={busy}
                  aria-invalid={invalidTags}
                  placeholder={t("kb.tagsHint")}
                  onChange={event => setTagsText(event.target.value)}
                  className="h-9 text-xs"
                />
                {invalidTags && <p role="alert" className="text-xs text-[var(--danger)]">{t("kb.tagsLimit")}</p>}
              </div>
            )}
            {error && <p role="alert" className="text-xs text-[var(--danger)]">{t("kb." + error)}</p>}
          </DialogBody>
          <DialogFooter className="border-t border-[var(--border)] px-6 py-3.5">
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>{t("kb.cancel")}</Button>
            <Button type="submit" size="sm" disabled={busy || !tags || invalidTags || !name.trim()}>{t("kb.save")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
