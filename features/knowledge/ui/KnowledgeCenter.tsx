"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { LibraryIcon, Link2Icon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/hooks/useI18n";
import {
  useKnowledgeCatalog,
  type KnowledgeCatalogState,
} from "../client/use-knowledge-catalog";
import { Documents } from "./Documents";
import { RefreshButton } from "./KnowledgeBadges";
import { LibraryDialog } from "./LibraryDialog";
import { SourceProfiles } from "./SourceProfiles";

export function KnowledgeCenter({
  catalogState,
  headerSlot,
  createFor,
  onEntryHandled,
}: {
  createFor?: string;
  onEntryHandled?: () => void;
  catalogState?: KnowledgeCatalogState;
  headerSlot?: HTMLElement | null;
}) {
  const { t } = useI18n();
  const fallback = useKnowledgeCatalog(catalogState ? null : "standalone");
  const state = catalogState ?? fallback;
  const { catalog, error, group, selected, revision, selectGroup, refresh, reload, refreshing } = state;

  const [modal, setModal] = useState<{ mode: "create" | "edit" | "delete"; id?: number; account: string }>();
  const [profileAccount, setProfileAccount] = useState<string>();

  useEffect(() => {
    if (!createFor) return;
    selectGroup("owned");
    setModal({ mode: "create", account: createFor });
    onEntryHandled?.();
  }, [createFor, onEntryHandled, selectGroup]);

  if (!catalog) {
    return (
      <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm">
        <LibraryIcon size={28} className="text-[var(--text-muted)]" aria-hidden="true" />
        <p className="text-[var(--text-muted)]">{t("kb." + (error || "loading"))}</p>
        {error && error !== "login" && error !== "relogin" && (
          <RefreshButton variant="outline" size="sm" loading={refreshing} onClick={() => void reload()} label={t("kb.retry")} />
        )}
      </div>
    );
  }

  const topActions = (
    <div className="flex items-center gap-2">
      {catalog.info.permissions.can_create && (
        <Button
          size="sm"
          className="gap-1.5"
          onClick={() => setModal({ mode: "create", account: catalog.account })}
        >
          <PlusIcon size={15} aria-hidden="true" />
          <span>{t("kb.create")}</span>
        </Button>
      )}
      {catalog.info.permissions.can_write && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label={t("kb.addExternalSource")}
                onClick={() => setProfileAccount(catalog.account)}
              >
                <Link2Icon size={15} aria-hidden="true" />
              </Button>
            }
          />
          <TooltipContent>{t("kb.addExternalSource")}</TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger
          render={
            <RefreshButton
              variant="outline"
              size="icon"
              className="h-8 w-8"
              loading={refreshing}
              aria-label={t("kb.refresh")}
              onClick={() => reload()}
            />
          }
        />
        <TooltipContent>{t("kb.refresh")}</TooltipContent>
      </Tooltip>
    </div>
  );

  return (
    <div key={catalog.account} className="flex min-h-0 flex-1 flex-col bg-[var(--chat-bg)] text-sm">
      {headerSlot ? (
        createPortal(topActions, headerSlot)
      ) : (
        <div className="flex items-center justify-end gap-2 border-b border-[var(--border)] bg-[var(--bg-panel)] px-4 py-2.5">
          {topActions}
        </div>
      )}

      {error && (
        <p role="alert" className="border-b border-rose-500/20 bg-rose-500/10 px-4 py-2 text-xs text-[var(--danger)]">
          {t("kb." + error)}
        </p>
      )}

      {/* Full-Width Workspace Card (Owned/Shared & Directory live in Extensions Sidebar) */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-panel)]">
          {selected ? (
            <Documents
              key={[
                group,
                selected.id,
                selected.share_id,
                selected.document_access,
                selected.can_edit,
                selected.can_search,
                selected.can_manage_publication,
                selected.can_publish,
                selected.can_share,
                revision,
              ].join(":")}
              library={selected}
              account={catalog.account}
              info={catalog.info}
              onManage={mode => setModal({ mode, id: selected.id, account: catalog.account })}
              onOpenProfiles={() => setProfileAccount(catalog.account)}
              refresh={refresh}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-[var(--text-muted)]">
              <LibraryIcon size={32} className="opacity-50" aria-hidden="true" />
              <p>{t("kb.empty")}</p>
              {group === "owned" && catalog.info.permissions.can_create && (
                <Button size="sm" className="gap-1.5" onClick={() => setModal({ mode: "create", account: catalog.account })}>
                  <PlusIcon size={15} aria-hidden="true" />
                  <span>{t("kb.create")}</span>
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      {profileAccount === catalog.account && catalog.info.permissions.can_write && (
        <SourceProfiles
          account={catalog.account}
          onClose={() => setProfileAccount(undefined)}
          onChanged={() => void reload()}
        />
      )}

      {modal && modal.account === catalog.account && (modal.mode === "create"
        ? catalog.info.permissions.can_create : selected?.can_edit && selected.id === modal.id) && (
        <LibraryDialog
          mode={modal.mode}
          account={catalog.account}
          library={modal.mode === "create" ? undefined : selected}
          onClose={() => setModal(undefined)}
          onSaved={id => {
            setModal(undefined);
            selectGroup("owned", id);
            void reload();
          }}
        />
      )}
    </div>
  );
}
