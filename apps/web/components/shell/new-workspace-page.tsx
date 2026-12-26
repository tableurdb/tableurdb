import { Button, Input, Label } from "@tableurdb/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { trpc } from "../../lib/trpc";
import { useLingui } from "@lingui/react/macro";
import { BaseMaker } from "./base-maker";
import { NotebookPage } from "./notebook-page";

/** A workspace the person will own, before it holds a base. */
export function NewWorkspacePage() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const errorText = useErrorText();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return (
    <NotebookPage
      title={t`New workspace`}
      description={t`A workspace holds bases and teams. It does not by itself let anyone open a base.`}
    >
      <BaseMaker>
        <form
          className="mt-6 flex max-w-md flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            void trpc.catalog.createWorkspace
              .mutate({ name: name.trim() })
              .then(async (created) => {
                await queryClient.invalidateQueries();
                void navigate({
                  to: "/w/$workspaceId",
                  params: { workspaceId: created.id },
                });
              })
              .catch((cause: unknown) => {
                setError(errorText(cause));
                setBusy(false);
              });
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="workspace-name">{t`Name`}</Label>
            <Input
              id="workspace-name"
              required
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          {error ? (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={busy || name.trim() === ""}>
            {t`Create the workspace`}
          </Button>
        </form>
      </BaseMaker>
    </NotebookPage>
  );
}
