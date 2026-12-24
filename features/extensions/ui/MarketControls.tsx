import { ChevronDownIcon, ClockIcon, LayoutGridIcon, LayoutListIcon, SlidersHorizontalIcon, StarIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/hooks/useI18n";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";

type OrganizationCategory = { id: number; name: string };
export type ViewMode = "cards" | "table";
export type Filter = { kind: "all" | "favorites" | "frequent" } | { kind: "category"; categoryId: number };
function getFilterLabel(filter: Filter, categories: OrganizationCategory[], t: (key: string) => string) {
  if (filter.kind === "favorites") return t("extensions.favorites");
  if (filter.kind === "frequent") return t("extensions.frequent");
  if (filter.kind === "category") return categories.find((category) => category.id === filter.categoryId)?.name ?? t("extensions.businessCategories");
  return t("extensions.allCapabilities");
}

export function ViewToggle({ viewMode, onChange }: { viewMode: ViewMode; onChange: (viewMode: ViewMode) => void }) {
  const { t } = useI18n();
  const buttonClass = (active: boolean) => `grid h-7 w-7 place-items-center rounded-[calc(var(--radius-control)-2px)] transition-colors ${active ? "bg-[var(--bg-selected)] text-[var(--text)] shadow-sm" : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"}`;
  return <div className="flex items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg-hover)] p-0.5">
    <Tooltip><TooltipTrigger render={<button type="button" aria-label={t("extensions.cardView")} className={buttonClass(viewMode === "cards")} onClick={() => onChange("cards")}><LayoutGridIcon className="h-4 w-4" /></button>} /><TooltipContent>{t("extensions.cardView")}</TooltipContent></Tooltip>
    <Tooltip><TooltipTrigger render={<button type="button" aria-label={t("extensions.tableView")} className={buttonClass(viewMode === "table")} onClick={() => onChange("table")}><LayoutListIcon className="h-4 w-4" /></button>} /><TooltipContent>{t("extensions.tableView")}</TooltipContent></Tooltip>
  </div>;
}

export function FilterMenu({ filter, categories, items, onChange, knowledge = false }: { filter: Filter; categories: OrganizationCategory[]; knowledge?: boolean; items: { categoryId?: number | null; isFavorite?: boolean; calls?: number }[]; onChange: (filter: Filter) => void }) {
  const { t } = useI18n();
  const active = (next: Filter) => next.kind === filter.kind && (next.kind !== "category" || filter.kind === "category" && next.categoryId === filter.categoryId);
  const countFor = (categoryId: number) => items.filter((item) => item.categoryId === categoryId).length;
  const itemClass = (selected: boolean) => `min-w-48 cursor-pointer text-[13px] text-[var(--text)] ${selected ? "font-medium" : "hover:bg-[var(--bg-hover)]"}`;
  const option = (label: string, next: Filter, icon?: React.ReactNode, count?: number) => <DropdownMenuItem key={label} className={itemClass(active(next))} style={active(next) ? { backgroundColor: "var(--bg-selected)" } : undefined} onClick={() => onChange(next)}>{icon}{label}{typeof count === "number" && <span className="ml-auto rounded-full bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] tabular-nums text-[var(--text-muted)]">{count}</span>}</DropdownMenuItem>;
  return <DropdownMenu><DropdownMenuTrigger render={<button type="button" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg-panel)] px-3 text-[13px] font-medium text-[var(--text)] transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"><SlidersHorizontalIcon className="h-3.5 w-3.5" />{knowledge && filter.kind === "all" ? t("kb.all") : getFilterLabel(filter, categories, t)}<ChevronDownIcon className="h-3.5 w-3.5 text-[var(--text-muted)]" /></button>} /><DropdownMenuContent className="w-56"><DropdownMenuGroup>{option(t(knowledge ? "kb.all" : "extensions.allCapabilities"), { kind: "all" }, undefined, items.length)}{option(t("extensions.favorites"), { kind: "favorites" }, <StarIcon className="h-3.5 w-3.5" />, items.filter((item) => item.isFavorite).length)}{!knowledge && option(t("extensions.frequent"), { kind: "frequent" }, <ClockIcon className="h-3.5 w-3.5" />, items.filter((item) => (item.calls ?? 0) >= 1000).length)}</DropdownMenuGroup><DropdownMenuSeparator /><DropdownMenuGroup><DropdownMenuLabel className="px-2 py-1.5 text-[13px] text-[var(--text-muted)]">{t("extensions.businessCategories")}</DropdownMenuLabel>{categories.map((category) => option(category.name, { kind: "category", categoryId: category.id }, undefined, countFor(category.id)))}</DropdownMenuGroup></DropdownMenuContent></DropdownMenu>;
}
