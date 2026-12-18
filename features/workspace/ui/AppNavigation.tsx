"use client";

import { useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { LabelTooltip } from "./LabelTooltip";
import { NavigationAutomationIcon } from "./NavigationAutomationIcon";
import { NavigationHomeIcon } from "./NavigationHomeIcon";
import { NavigationExtensionsIcon } from "./NavigationExtensionsIcon";
import { NavigationSubagentsIcon } from "./NavigationSubagentsIcon";
import styles from "./AppNavigation.module.css";

export type AppView = "chat" | "extensions" | "automation" | "subagents";

export function AppNavigation({ view, onNavigate, extensionsEnabled, mobile = false, children }: {
  view: AppView;
  onNavigate: (view: AppView) => void;
  extensionsEnabled: boolean;
  mobile?: boolean;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [partnerReplayCount, setPartnerReplayCount] = useState(0);
  const items = [
    { id: "chat" as const, label: t("sidebar.home"), disabled: false, icon: <NavigationHomeIcon selected={view === "chat"} className={styles.icon} /> },
    { id: "extensions" as const, label: t("sidebar.extensionsCenter"), disabled: !extensionsEnabled, icon: <NavigationExtensionsIcon selected={view === "extensions"} className={styles.icon} /> },
    { id: "automation" as const, label: t("automation.navigation"), disabled: false, icon: <NavigationAutomationIcon selected={view === "automation"} className={styles.icon} /> },
    {
      id: "subagents" as const,
      label: t("subagents.navigation"),
      disabled: false,
      icon: (
        <NavigationSubagentsIcon
          key={partnerReplayCount}
          selected={view === "subagents"}
          replayOnMount={partnerReplayCount > 0}
          className={styles.icon}
        />
      ),
    },
  ];
  return (
    <nav className={mobile ? styles.drawer : styles.rail} aria-label={t("sidebar.navigation")} data-app-navigation>
      <div className={styles.items}>
        {items.map(({ id, label, disabled, icon }) => (
          <LabelTooltip key={id} content={disabled ? t("workspace.selectProject") : label} side={mobile ? "bottom" : "right"}>
            <button
              type="button"
              className={styles.item}
              aria-label={label}
              aria-current={view === id ? "page" : undefined}
              aria-disabled={disabled || undefined}
              onClick={() => {
                if (disabled) return;
                if (id === "subagents" && view === id) setPartnerReplayCount(count => count + 1);
                onNavigate(id);
              }}
            >
              {icon}
              {mobile && <span>{label}</span>}
            </button>
          </LabelTooltip>
        ))}
      </div>
      {children}
    </nav>
  );
}
