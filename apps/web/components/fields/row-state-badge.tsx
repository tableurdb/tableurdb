import { OptionBadge } from "@tableurdb/ui";
import { useLingui } from "@lingui/react";
import { rowStateWord, useRowStates } from "./use-row-states";

/**
 * A row's state, by its circuit's word for it (ADR 0133): the field's own
 * states, else those of the table in view.
 */
export function RowStateBadge(props: {
  stateKey: string;
  states?: readonly { key: string; label: string }[] | null;
}) {
  const { i18n } = useLingui();
  const inView = useRowStates();
  const states = props.states ?? inView;
  return (
    <OptionBadge>{rowStateWord(states, props.stateKey, i18n)}</OptionBadge>
  );
}
