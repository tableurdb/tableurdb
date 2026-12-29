import { Button, Input, Label } from "@tableurdb/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useLingui } from "@lingui/react/macro";
import { useState, type SubmitEvent } from "react";
import { trpc, useTRPC } from "../../lib/trpc";
import { SavedHere, useSaving } from "../shell/save-state";
import { OWN_ADDRESS_HINT } from "./own-address";

/**
 * The person's name, which they change themselves, unless an identity
 * provider that provisions the account keeps it.
 */
export function ProfileForm(props: {
  displayName: string;
  nameManaged: boolean;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const [name, setName] = useState(props.displayName);
  const saving = useSaving();
  const busy = saving.busy;
  // A rename saved elsewhere (another tab) shows here unless one is typed.
  const [shown, setShown] = useState(props.displayName);
  if (shown !== props.displayName) {
    setShown(props.displayName);
    setName(props.displayName);
  }
  const changed = name.trim() !== "" && name.trim() !== props.displayName;

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!changed) return;
    await saving.save("name", async () => {
      await trpc.auth.rename.mutate({ displayName: name.trim() });
      await queryClient.invalidateQueries({
        queryKey: api.session.current.queryKey(),
      });
    });
  }

  return (
    <form className="flex max-w-md flex-col gap-3" onSubmit={submit}>
      <div className="flex flex-col gap-1">
        <Label htmlFor="profile-name">{t`Display name`}</Label>
        <div className="flex gap-2">
          <Input
            id="profile-name"
            autoComplete="name"
            maxLength={80}
            value={name}
            readOnly={props.nameManaged}
            aria-describedby={
              props.nameManaged ? OWN_ADDRESS_HINT : "profile-name-hint"
            }
            onChange={(event) => setName(event.target.value)}
          />
          {props.nameManaged ? null : (
            <Button type="submit" variant="outline" disabled={busy || !changed}>
              {t`Save`}
            </Button>
          )}
        </div>
        {props.nameManaged ? null : (
          <p id="profile-name-hint" className="text-xs text-muted-foreground">
            {t`Others see this name in comments, history, and signatures.`}
          </p>
        )}
        <SavedHere saving={saving} at="name" />
      </div>
    </form>
  );
}
