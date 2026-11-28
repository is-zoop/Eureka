import styles from "@/features/workspace/ui/Sidebar.module.css";

export function SessionRowTitle({ title }: { title: string }) {
  return <span className={styles.sessionTitle} style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0, flex: 1 }}>
    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{title}</span>
  </span>;
}
