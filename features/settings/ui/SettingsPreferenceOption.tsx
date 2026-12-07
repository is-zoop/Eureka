import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { CheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./SettingsPreference.module.css";

export function SettingsPreferenceOption({ id, value, label, icon, detail, children }: {
  id?: string;
  value: string;
  label: string;
  icon?: ReactNode;
  detail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <RadioGroupPrimitive.Item id={id} value={value} className={styles.option}>
      <span aria-hidden="true">{children}</span>
      <span className={styles.optionLabel}>
        {icon && <span className={styles.optionIcon}>{icon}</span>}
        <span>{label}</span>
        {detail}
        <span className={styles.selectedMark} aria-hidden="true">
          <CheckIcon size={10} strokeWidth={2} />
        </span>
      </span>
    </RadioGroupPrimitive.Item>
  );
}
