import { useLingui } from "@lingui/react/macro";

/** Beside a name: a program acts as this account, not a person (ADR 0269). */
export function ProgramMark() {
  const { t } = useLingui();
  return (
    <span className="ml-1 shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
      {t`Program`}
    </span>
  );
}
