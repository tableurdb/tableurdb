import { ROLES } from "@tableurdb/core";
import { Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { useTRPC } from "../../lib/trpc";
import { useRoleLabel } from "./role-label";

/** The roles an administrator made (ADR 0128), which a base gives too. */
function useMadeRoles() {
  const api = useTRPC();
  return useQuery(api.catalog.madeRoles.queryOptions());
}

/**
 * A list that gives a role: the four, then the roles made in
 * Administration, each by its id. A made role is chosen as the four are; the
 * server refuses one that gives more than the giver holds. A program is not
 * offered to own a base (ADR 0269). `children` are the choices before them.
 *
 * The made roles are asked for here, where the list is drawn: a browser's
 * list keeps the first of its choices for a value that comes after it.
 */
export function RoleSelect({
  program,
  children,
  ...list
}: Omit<ComponentProps<typeof Select>, "value"> & {
  value: string;
  program?: boolean;
}) {
  const { t } = useLingui();
  const roleLabel = useRoleLabel();
  const made = useMadeRoles();
  const roles = made.data?.roles ?? [];
  const shipped = ROLES.filter((value) => !program || value !== "owner");
  // Held, and not among them: read a moment later, or not read at all.
  const unnamed =
    list.value !== "" &&
    !(ROLES as readonly string[]).includes(list.value) &&
    !roles.some((role) => role.id === list.value);
  return (
    <Select {...list}>
      {children}
      {unnamed ? (
        <option value={list.value} disabled>
          {t`A role made in Administration`}
        </option>
      ) : null}
      {shipped.map((value) => (
        <option key={value} value={value}>
          {roleLabel(value)}
        </option>
      ))}
      {roles.length > 0 ? (
        <optgroup label={t`Roles made in Administration`}>
          {roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </optgroup>
      ) : null}
    </Select>
  );
}

/** The name of a list's value: one of the four, or a made role by its id. */
export function useRoleChoiceLabel() {
  const roleLabel = useRoleLabel();
  const made = useMadeRoles();
  return (value: string): string =>
    made.data?.roles.find((role) => role.id === value)?.name ??
    roleLabel(value);
}
