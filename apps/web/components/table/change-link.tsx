import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Input,
  Label,
  Select,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { useWhen } from "../../lib/i18n";
import { useSubmitGuard } from "../../lib/submit-guard";
import { trpc, useTRPC } from "../../lib/trpc";
import { linkChange, type LinkShown, parseEmbedSites } from "./link-change";
import { LinkLives } from "./link-lives";
import { SignedInOnly } from "./signed-in-only";

/**
 * Changes a public link its reader made: its address stays, for whoever has
 * it. Another password is asked of them all, those inside included.
 */
export function ChangeLink({
  link,
  form,
  oncePerPerson,
  onClose,
  onChanged,
}: {
  link: LinkShown;
  /** It opens a form. */
  form: boolean;
  /** That form takes one answer from each person, and so asks who answers. */
  oncePerPerson: boolean;
  onClose: () => void;
  /** Once it is changed: the list is read again. */
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const when = useWhen();
  const api = useTRPC();
  // The instance's rule for public links (ADR 0043).
  const instance = useQuery(api.auth.instance.queryOptions());
  const passwordOnly = instance.data?.publicLinks === "password";
  const signInAsked = instance.data?.publicLinks === "signed_in";
  const [password, setPassword] = useState("");
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState("same");
  const [allowCopy, setAllowCopy] = useState(link.allowCopy ?? false);
  const [sites, setSites] = useState((link.embedOrigins ?? []).join(" "));
  const [signedInOnly, setSignedInOnly] = useState(link.signedInOnly);
  const forSignedIn = signedInOnly || signInAsked;
  const [refusal, setRefusal] = useState("");
  const saving = useSubmitGuard();
  const end = link.expiresAt === null ? null : when.day(link.expiresAt);
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        title={t`Change this link`}
        description={t`Its address stays the same, for everyone who has it.`}
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void saving.guard(async () => {
              setRefusal("");
              try {
                await trpc.catalog.changeShare.mutate({
                  shareId: link.id,
                  ...linkChange(link, {
                    password,
                    open,
                    days,
                    allowCopy,
                    sites: parseEmbedSites(sites),
                    signedInOnly: forSignedIn,
                  }),
                });
                await onChanged();
                onClose();
              } catch (cause) {
                setRefusal(errorText(cause));
              }
            });
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="link-password">
              {link.protected
                ? t`New password`
                : passwordOnly
                  ? t`Password`
                  : t`Password (optional)`}
            </Label>
            <Input
              id="link-password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              required={passwordOnly && !link.protected}
              disabled={open}
              value={password}
              aria-describedby="link-password-hint"
              onChange={(event) => setPassword(event.target.value)}
            />
            <p
              id="link-password-hint"
              className="text-xs text-muted-foreground"
            >
              {link.protected
                ? t`Left empty, the link keeps the one it has. Another is asked of everyone, those who gave the last one included.`
                : t`It will be asked of everyone who opens the link, those who have it already included.`}
            </p>
            {link.protected && !passwordOnly ? (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={open}
                  onChange={(event) => setOpen(event.target.checked)}
                />
                {t`Take the password off`}
              </label>
            ) : null}
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="link-days">{t`Expiry, from today`}</Label>
            <Select
              id="link-days"
              value={days}
              onChange={(event) => setDays(event.target.value)}
            >
              <option value="same">
                {end === null
                  ? t`As it is`
                  : link.ended
                    ? t`As it is (expired on ${{ date: end }})`
                    : t`As it is (${{ date: end }})`}
              </option>
              <LinkLives />
            </Select>
          </div>
          <SignedInOnly
            checked={signedInOnly}
            askedBy={signInAsked ? "instance" : oncePerPerson ? "form" : null}
            form={form}
            onChange={setSignedInOnly}
          />
          {link.allowCopy === undefined ? null : (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={allowCopy}
                onChange={(event) => setAllowCopy(event.target.checked)}
              />
              {t`Allow copying the data`}
            </label>
          )}
          {link.embedOrigins === undefined ? null : (
            <div className="flex flex-col gap-1">
              <Label htmlFor="link-sites">
                {t`Sites that may embed it (optional)`}
              </Label>
              <Input
                id="link-sites"
                value={sites}
                placeholder="https://portal.example.com"
                aria-describedby="link-sites-hint"
                onChange={(event) => setSites(event.target.value)}
              />
              <p id="link-sites-hint" className="text-xs text-muted-foreground">
                {t`The addresses of the sites that may show this link in a frame, each starting with https://. Without one, no site can.`}
              </p>
            </div>
          )}
          {refusal ? (
            <p role="alert" className="text-sm text-danger">
              {refusal}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t`Cancel`}
            </Button>
            <Button type="submit" aria-disabled={saving.busy || undefined}>
              {t`Save`}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
