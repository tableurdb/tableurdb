import {
  Button,
  Input,
  Label,
  Loading,
  notice,
  Select,
  SkeletonRows,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { trpc, useTRPC } from "../../lib/trpc";
import { RuledSection } from "../shell/notebook-page";
import { LoadFailed } from "../shell/load-failed";
import { LinkList } from "../table/link-list";
import { LinkLives } from "../table/link-lives";
import { MadeLink } from "../table/made-link";
import { SignedInOnly } from "../table/signed-in-only";
import { sayAndReport } from "../../lib/act";

/**
 * Links that show the whole base read-only (ROADMAP row 93), each table as
 * the person who made the link reads it, with a view's link's password and
 * expiry. A link is shown once, when it is made.
 */
export function BaseLinks({ baseId }: { baseId: string }) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const shares = useQuery(api.catalog.baseShares.queryOptions({ baseId }));
  // The instance's rule for public links (ADR 0043).
  const instance = useQuery(api.auth.instance.queryOptions());
  const links = instance.data?.publicLinks ?? "allowed";
  const [password, setPassword] = useState("");
  const [days, setDays] = useState("");
  const [signedInOnly, setSignedInOnly] = useState(false);
  const signInAsked = links === "signed_in";
  const [link, setLink] = useState("");
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.baseShares.queryKey({ baseId }),
    });

  return (
    <RuledSection
      title={t`Read-only link`}
      description={t`Anyone with the link reads every table of the base, as you read them, and changes nothing. Files and the tables of a connected database stay out.`}
    >
      {links === "off" ? (
        <p role="status" className={notice()}>
          {t`An administrator turned public links off on this instance. Links made before no longer open.`}
        </p>
      ) : (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            try {
              const created = await trpc.catalog.createBaseShare.mutate({
                baseId,
                password: password || undefined,
                expiresInDays: days ? Number(days) : undefined,
                signedInOnly: signedInOnly || signInAsked,
              });
              setLink(`${window.location.origin}/s/b/${created.token}`);
              setPassword("");
              await refresh();
            } catch (cause) {
              sayAndReport(cause, errorText);
            }
          }}
        >
          <div className="flex min-w-48 flex-1 flex-col gap-1">
            <Label htmlFor="base-link-password">
              {links === "password" ? t`Password` : t`Password (optional)`}
            </Label>
            <Input
              id="base-link-password"
              type="password"
              minLength={8}
              required={links === "password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          <div className="flex max-w-full flex-col gap-1">
            <Label htmlFor="base-link-days">{t`Expiry`}</Label>
            <Select
              id="base-link-days"
              className="w-auto max-w-full min-w-56"
              value={days}
              onChange={(event) => setDays(event.target.value)}
            >
              <LinkLives />
            </Select>
          </div>
          <div className="w-full">
            <SignedInOnly
              checked={signedInOnly}
              askedBy={signInAsked ? "instance" : null}
              form={false}
              onChange={setSignedInOnly}
            />
          </div>
          <Button type="submit" size="sm" variant="outline">
            <Link2 className="h-4 w-4" aria-hidden />
            {t`Make a read-only link`}
          </Button>
        </form>
      )}
      {link ? <MadeLink link={link} /> : null}
      {shares.isError && !shares.data ? (
        <LoadFailed error={shares.error} part />
      ) : null}
      {shares.isLoading ? (
        <Loading>
          <SkeletonRows rows={2} />
        </Loading>
      ) : null}
      {shares.data ? (
        <LinkList
          links={shares.data.shares.filter((share) => !share.revoked)}
          onChanged={refresh}
        />
      ) : null}
    </RuledSection>
  );
}
