import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useWhen } from "../../lib/i18n";
import { useTRPC } from "../../lib/trpc";
import { ChangeLink } from "./change-link";
import type { LinkShown } from "./link-change";
import { RevokeLink } from "./revoke-link";

/** A public link in the list of those that open one thing. */
export type ListedLink = LinkShown & {
  createdAt: string;
  createdBy: string;
  revoked: boolean;
  /** Its reader's own, which they alone change. */
  mine: boolean;
};

/**
 * The public links of a view, of a whole base or of a dashboard: who made
 * each, what it asks and until when, changed by its author and revoked by
 * whoever manages what it opens.
 */
export function LinkList<Link extends ListedLink>({
  links,
  form,
  oncePerPerson,
  onChanged,
  children,
}: {
  links: readonly Link[];
  /** They open a form. */
  form?: boolean;
  /** That form takes one answer from each person, and so asks who answers. */
  oncePerPerson?: boolean;
  /** Once one is changed or revoked: the list is read again. */
  onChanged: () => Promise<unknown>;
  /** What else is said of one, which may answer in the line above the list. */
  children?: (link: Link, say: (text: string) => void) => ReactNode;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const when = useWhen();
  // The instance's rule for public links (ADR 0043).
  const instance = useQuery(api.auth.instance.queryOptions());
  const off = instance.data?.publicLinks === "off";
  const [revoking, setRevoking] = useState<string | null>(null);
  const [changing, setChanging] = useState<LinkShown | null>(null);
  const [said, setSaid] = useState("");
  return (
    <>
      <p role="status" className="text-sm empty:hidden">
        {said}
      </p>
      {links.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">{t`No link yet.`}</p>
      ) : (
        <ul className="mt-1 divide-y divide-border text-sm">
          {links.map((link) => {
            const about = [
              link.expiresAt
                ? link.ended
                  ? t`Expired on ${{ date: when.day(link.expiresAt) }}`
                  : t`Expires on ${{ date: when.day(link.expiresAt) }}`
                : null,
              link.signedInOnly || oncePerPerson
                ? t`Signed-in people only`
                : null,
              link.allowCopy ? t`Copying allowed` : null,
            ].filter(Boolean);
            const sites = link.embedOrigins ?? [];
            return (
              <li key={link.id} className="flex items-center gap-2 py-1.5">
                {link.protected ? (
                  <Lock
                    className="h-3.5 w-3.5 opacity-60"
                    aria-label={t`Password protected`}
                  />
                ) : null}
                <span className="min-w-0 flex-1">
                  {/* Said whole, on as many lines as it takes: a link's
                      expiry is what its reader came to read. */}
                  <span className="block">
                    {t`Created by ${{ name: link.createdBy }} on ${{ date: when.instant(link.createdAt) }}`}
                  </span>
                  {about.length > 0 ? (
                    <span className="block text-xs text-muted-foreground">
                      {about.join(" · ")}
                    </span>
                  ) : null}
                  {sites.length > 0 ? (
                    <span className="block break-words text-xs text-muted-foreground">
                      {t`Embedded in ${{ sites: sites.join(", ") }}`}
                    </span>
                  ) : null}
                  {children?.(link, setSaid)}
                </span>
                {link.revoked ? (
                  <span className="text-xs text-muted-foreground">
                    {t`revoked`}
                  </span>
                ) : (
                  <>
                    {link.mine && !off ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={t`Change the link created on ${{ date: when.instant(link.createdAt) }}`}
                        onClick={() => {
                          setSaid("");
                          setChanging(link);
                        }}
                      >
                        {t`Change`}
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={t`Revoke the link created by ${{ name: link.createdBy }}`}
                      onClick={() => setRevoking(link.id)}
                    >
                      {t`Revoke`}
                    </Button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {changing ? (
        <ChangeLink
          link={changing}
          form={form === true}
          oncePerPerson={oncePerPerson === true}
          onClose={() => setChanging(null)}
          onChanged={async () => {
            await onChanged();
            setSaid(t`The link is changed. Its address is the same.`);
          }}
        />
      ) : null}
      <RevokeLink
        shareId={revoking}
        onClose={() => setRevoking(null)}
        onRevoked={onChanged}
      />
    </>
  );
}
