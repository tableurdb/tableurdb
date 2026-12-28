import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { peopleOf, useNamed } from "./people";
import { useTRPC } from "./trpc";

/** A base's people, and those its rows name. */
export function usePeople(baseId: string, enabled = true) {
  const api = useTRPC();
  const read = useQuery({
    ...api.catalog.collaborators.queryOptions({ baseId }),
    enabled,
  });
  const named = useNamed();
  const members = read.data?.users;
  const people = useMemo(
    () => peopleOf(members ?? [], named),
    [members, named],
  );
  return {
    people,
    /** Why the base's people could not be read, when nothing of them was. */
    failed: members ? null : read.error,
  };
}
