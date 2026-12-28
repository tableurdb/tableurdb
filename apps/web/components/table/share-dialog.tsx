import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Input,
  Label,
  Loading,
  notice,
  Select,
  SkeletonRows,
} from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Link2, Lock } from "lucide-react";
import { useState } from "react";
import { useCopy } from "../../lib/clipboard";
import { trpc, useTRPC } from "../../lib/trpc";
import type { ViewItem } from "../../lib/types";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../../lib/errors";
import { useWhen } from "../../lib/i18n";
import { useSubmitGuard } from "../../lib/submit-guard";
import { ChangeLink } from "./change-link";
import { type LinkShown, parseEmbedSites } from "./link-change";
import { LinkLives } from "./link-lives";
import { RevokeLink } from "./revoke-link";
import { SignedInOnly } from "./signed-in-only";
import { LoadFailed } from "../shell/load-failed";

/** What a site pastes to show the link in a frame. */
export function embedCode(link: string, title: string): string {
  const escaped = title.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<iframe src="${link}" title="${escaped}" loading="lazy" style="width: 100%; height: 600px; border: 0"></iframe>`;
}

export function ShareDialog({
  view,
  onClose,
}: {
  view: ViewItem;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const copy = useCopy();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const shares = useQuery(api.catalog.shares.queryOptions({ viewId: view.id }));
  // The instance's rule for public links (ADR 0043).
  const instance = useQuery(api.auth.instance.queryOptions());
  const links = instance.data?.publicLinks ?? "allowed";
  const [password, setPassword] = useState("");
  const [days, setDays] = useState("");
  const [allowCopy, setAllowCopy] = useState(false);
  const [signedInOnly, setSignedInOnly] = useState(false);
  const signInAsked = links === "signed_in";
  const forSignedIn = signedInOnly || signInAsked;
  const [sites, setSites] = useState("");
  const [link, setLink] = useState("");
  const [embedded, setEmbedded] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [changing, setChanging] = useState<LinkShown | null>(null);
  const [refusal, setRefusal] = useState("");
  const when = useWhen();
  const creating = useSubmitGuard();
  const showing = useSubmitGuard();
  const [said, setSaid] = useState("");
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.shares.queryKey({ viewId: view.id }),
    });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t`Share “${{ name: view.name }}”`}
        description={
          view.viewType === "form"
            ? t`Anyone with the link can submit a response, recorded under your name.`
            : view.viewType === "grid"
              ? t`Anyone with the link reads this view's rows, with your rights, and changes nothing. Files stay out.`
              : view.viewType === "calendar"
                ? t`Anyone with the link reads this view's rows on its calendar, or as cards if the view hides their date, with your rights, and changes nothing. Files stay out.`
                : view.viewType === "kanban"
                  ? t`Anyone with the link reads this view's rows in its columns, or as cards if the view hides the field they come from, with your rights, and changes nothing. Files stay out.`
                  : t`Anyone with the link reads this view's rows as cards, with your rights, and changes nothing. Files stay out.`
        }
      >
        {links === "off" ? (
          <p role="status" className={notice()}>
            {t`An administrator turned public links off on this instance. Links made before no longer open.`}
          </p>
        ) : null}
        <form
          hidden={links === "off"}
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void creating.guard(async () => {
              setRefusal("");
              try {
                const created = await trpc.catalog.createShare.mutate({
                  viewId: view.id,
                  password: password || undefined,
                  expiresInDays: days ? Number(days) : undefined,
                  allowCopy,
                  signedInOnly: forSignedIn,
                  embedOrigins: parseEmbedSites(sites),
                });
                setLink(`${window.location.origin}/s/${created.token}`);
                setEmbedded(parseEmbedSites(sites).length > 0);
                setPassword("");
                setSites("");
                await refresh();
              } catch (cause) {
                // Said above Create a link: a toast would cover it.
                setRefusal(errorText(cause));
              }
            });
          }}
        >
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="share-password">
                {links === "password" ? t`Password` : t`Password (optional)`}
              </Label>
              <Input
                id="share-password"
                type="password"
                minLength={8}
                required={links === "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="share-days">{t`Expiry`}</Label>
              <Select
                id="share-days"
                value={days}
                onChange={(event) => setDays(event.target.value)}
              >
                <LinkLives />
              </Select>
            </div>
          </div>
          <SignedInOnly
            checked={signedInOnly}
            required={signInAsked}
            form={view.viewType === "form"}
            onChange={setSignedInOnly}
          />
          {view.viewType !== "form" ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={allowCopy}
                onChange={(event) => setAllowCopy(event.target.checked)}
              />
              {t`Allow copying the data`}
            </label>
          ) : null}
          <div className="flex flex-col gap-1">
            <Label htmlFor="share-sites">
              {t`Sites that may embed it (optional)`}
            </Label>
            <Input
              id="share-sites"
              value={sites}
              placeholder="https://portal.example.com"
              aria-describedby="share-sites-hint"
              onChange={(event) => setSites(event.target.value)}
            />
            <p id="share-sites-hint" className="text-xs text-muted-foreground">
              {t`The addresses of the sites that may show this link in a frame, each starting with https://. Without one, no site can.`}
            </p>
          </div>
          {refusal ? (
            <p role="alert" className="text-sm text-danger">
              {refusal}
            </p>
          ) : null}
          {/* Not `disabled`: a focused button that is takes no key, and
              Escape would no longer close the dialog. */}
          <Button
            type="submit"
            className="self-start"
            aria-disabled={creating.busy || undefined}
          >
            <Link2 className="h-4 w-4" aria-hidden />
            {t`Create a link`}
          </Button>
        </form>
        {link ? (
          <div className="mt-3 flex items-center gap-2 rounded-md border border-primary/40 bg-accent/40 p-2">
            <code className="min-w-0 flex-1 truncate text-xs">{link}</code>
            <Button
              size="xs"
              variant="outline"
              onClick={() => copy(link, t`Link copied`)}
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              {t`Copy`}
            </Button>
          </div>
        ) : null}
        {link && embedded ? (
          <div className="mt-2 flex items-center gap-2 rounded-md border border-border p-2">
            <code className="min-w-0 flex-1 truncate text-xs">
              {embedCode(link, view.name)}
            </code>
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                copy(embedCode(link, view.name), t`Embed code copied`)
              }
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              {t`Copy the embed code`}
            </Button>
          </div>
        ) : null}
        <p className="mt-4 text-xs text-muted-foreground">
          {t`The link is shown only once. Existing links:`}
        </p>
        {shares.isError && !shares.data ? (
          <LoadFailed error={shares.error} part />
        ) : null}
        {shares.isLoading ? (
          <Loading>
            <SkeletonRows rows={2} />
          </Loading>
        ) : null}
        {shares.data && shares.data.shares.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">{t`No link yet.`}</p>
        ) : null}
        <p role="status" className="text-sm empty:hidden">
          {said}
        </p>
        <ul className="mt-1 divide-y divide-border text-sm">
          {(shares.data?.shares ?? []).map((share) => (
            <li key={share.id} className="flex items-center gap-2 py-1.5">
              {share.protected ? (
                <Lock
                  className="h-3.5 w-3.5 opacity-60"
                  aria-label={t`Password protected`}
                />
              ) : null}
              <span className="min-w-0 flex-1">
                {/* Said whole, on as many lines as it takes: a link's
                    expiry is what its reader came to read. */}
                <span className="block">
                  {t`Created by ${{ name: share.createdBy }} on ${{ date: when.instant(share.createdAt) }}`}
                </span>
                {share.expiresAt || share.allowCopy || share.signedInOnly ? (
                  <span className="block text-xs text-muted-foreground">
                    {[
                      share.expiresAt
                        ? share.ended
                          ? t`Expired on ${{ date: when.day(share.expiresAt) }}`
                          : t`Expires on ${{ date: when.day(share.expiresAt) }}`
                        : null,
                      share.signedInOnly ? t`Signed-in people only` : null,
                      share.allowCopy ? t`Copying allowed` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                ) : null}
                {share.embedOrigins.length > 0 ? (
                  <span className="block break-words text-xs text-muted-foreground">
                    {t`Embedded in ${{ sites: share.embedOrigins.join(", ") }}`}
                  </span>
                ) : null}
                {share.waiting.length > 0 ? (
                  <span className="mt-1 block break-words text-xs">
                    {t`Added to the table since, and not on this link: ${{ fields: share.waiting.map((field) => field.label).join(", ") }}`}
                  </span>
                ) : null}
                {share.waiting.length > 0 && shares.data?.mayShowFields ? (
                  <Button
                    size="xs"
                    variant="outline"
                    className="mt-1"
                    aria-label={t`Show them on the link created by ${{ name: share.createdBy }}`}
                    aria-disabled={showing.busy || undefined}
                    onClick={() =>
                      void showing.guard(async () => {
                        setSaid("");
                        try {
                          await trpc.catalog.showFieldsOnShare.mutate({
                            shareId: share.id,
                            fields: share.waiting.map((field) => field.id),
                          });
                          await refresh();
                          setSaid(t`The link now shows them.`);
                        } catch (cause) {
                          setSaid(errorText(cause));
                        }
                      })
                    }
                  >
                    {t`Show them`}
                  </Button>
                ) : null}
              </span>
              {share.revoked ? (
                <span className="text-xs text-muted-foreground">
                  {t`revoked`}
                </span>
              ) : (
                <>
                  {share.mine && links !== "off" ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={t`Change the link created on ${{ date: when.instant(share.createdAt) }}`}
                      onClick={() => {
                        setSaid("");
                        setChanging({
                          ...share,
                          allowCopy:
                            view.viewType === "form"
                              ? undefined
                              : share.allowCopy,
                        });
                      }}
                    >
                      {t`Change`}
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={t`Revoke the link created by ${{ name: share.createdBy }}`}
                    onClick={() => setRevoking(share.id)}
                  >
                    {t`Revoke`}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
        {changing ? (
          <ChangeLink
            link={changing}
            form={view.viewType === "form"}
            onClose={() => setChanging(null)}
            onChanged={async () => {
              await refresh();
              setSaid(t`The link is changed. Its address is the same.`);
            }}
          />
        ) : null}
        <RevokeLink
          shareId={revoking}
          onClose={() => setRevoking(null)}
          onRevoked={refresh}
        />
      </DialogContent>
    </Dialog>
  );
}
