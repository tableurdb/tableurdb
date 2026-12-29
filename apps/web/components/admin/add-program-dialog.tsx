import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  Input,
  Label,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { useNeeds } from "../../lib/form-needs";
import { useSubmitGuard } from "../../lib/submit-guard";
import { trpc } from "../../lib/trpc";
import { Refusal, useRefusal } from "../shell/dialogs";
import { FirstBases, type FirstBase } from "./first-bases";

/**
 * Adds an account a program acts as (ADR 0269): its name, and the bases it
 * reaches. Its tokens are made on its page, which opens next.
 */
export function AddProgramDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (userId: string) => void;
}) {
  const { t } = useLingui();
  const [name, setName] = useState("");
  const [bases, setBases] = useState<FirstBase[]>([]);
  const needs = useNeeds();
  const refusal = useRefusal();
  const adding = useSubmitGuard();
  const add = async () => {
    refusal.clear();
    try {
      const { userId } = await trpc.admin.createProgram.mutate({
        displayName: name.trim(),
        memberships: bases.map(({ baseId, role }) => ({ baseId, role })),
      });
      onAdded(userId);
    } catch (cause) {
      refusal.say(cause);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        title={t`Add a program`}
        description={t`An account of its own for a script, a connector or an assistant: nobody signs in to it, and it goes on when whoever set it up leaves. It holds roles as a person does, and acts with the tokens you make on its page.`}
      >
        <div className="flex flex-col gap-3">
          <form
            id="add-program"
            noValidate
            className="flex flex-col gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              const ready = needs.met([
                {
                  missing: !name.trim(),
                  say: t`Give the program a name.`,
                  field: "add-program-name",
                },
              ]);
              if (ready) void adding.guard(add);
            }}
          >
            <Label htmlFor="add-program-name">{t`Name`}</Label>
            <Input
              id="add-program-name"
              aria-invalid={needs.invalid("add-program-name")}
              autoComplete="off"
              maxLength={80}
              placeholder={t`Nightly import`}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </form>
          <FirstBases
            program
            chosen={bases}
            onChange={setBases}
            hint={t`The bases it reaches, and its role on each: the least it needs. It owns none.`}
          />
        </div>
        <Refusal text={needs.said ?? refusal.text} />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t`Cancel`}
          </Button>
          <Button type="submit" form="add-program" disabled={adding.busy}>
            {t`Add`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
