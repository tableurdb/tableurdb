import { Button, Input } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Copy, Trash2 } from "lucide-react";
import { useCopy } from "../../lib/clipboard";
import { useWhen } from "../../lib/i18n";
import { sortRows } from "../../lib/sort-rows";
import { ShownOnce } from "../shell/shown-once";
import { useColumnSort } from "../sort-header";
import {
  ActionsCell,
  ActionsHead,
  AdminTable,
  adminCell,
  AdminTableHead,
} from "./admin-list";

/** What Administration lists of a token it gave: the API's, provisioning's. */
export type ListedToken = {
  id: string;
  name: string;
  createdBy: string;
  /** False once its maker is no longer an active administrator. */
  active: boolean;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
};

type Column = "name" | "more" | "by" | "created" | "expires" | "used";

/**
 * The tokens of a page of Administration: the list, sorted by any column,
 * each revoked from its line, then the one just made, shown once, right above
 * the form that made it. A page may add one column of its own after the name
 * (`more`).
 */
export function TokenList<Token extends ListedToken>({
  tokens,
  fresh,
  onFreshSeen,
  more,
  empty,
  onRevoke,
}: {
  tokens: readonly Token[];
  /** The secret of the token just made, until it is said copied. */
  fresh: string | null;
  onFreshSeen: () => void;
  more?: { label: string; value: (token: Token) => string };
  /** What the page says when it has no token yet. */
  empty: string;
  onRevoke: (token: Token) => void;
}) {
  const { t } = useLingui();
  const date = useWhen().instant;
  const copy = useCopy();
  const columns = useColumnSort<Column>();
  const sorted = sortRows(
    tokens,
    columns.sort,
    (token, key) => {
      if (key === "name") return token.name;
      if (key === "more") return more ? more.value(token) : "";
      if (key === "by") return token.createdBy;
      if (key === "created") return token.createdAt;
      if (key === "expires") return token.expiresAt;
      return token.lastUsedAt;
    },
    (token) => token.id,
  );
  return (
    <>
      {sorted.length > 0 ? (
        <AdminTable label={t`Tokens`}>
          <AdminTableHead>
            <tr>
              {columns.header("name", t`Name`, adminCell())}
              {more ? columns.header("more", more.label, adminCell()) : null}
              {columns.header("by", t`Created by`, adminCell())}
              {columns.header("created", t`Created`, adminCell())}
              {columns.header("expires", t`Expires`, adminCell())}
              {columns.header("used", t`Last used`, adminCell())}
              <ActionsHead />
            </tr>
          </AdminTableHead>
          <tbody>
            {sorted.map((token) => (
              <tr key={token.id} className="border-t border-border">
                <td className={adminCell("font-medium")}>{token.name}</td>
                {more ? (
                  <td className={adminCell()}>{more.value(token)}</td>
                ) : null}
                <td className={adminCell()}>
                  {token.createdBy}
                  {token.active ? null : (
                    <span className="ml-1 text-xs text-danger">
                      {t`(inactive: disabled, or no longer an administrator)`}
                    </span>
                  )}
                </td>
                <td className={adminCell("text-xs")}>
                  {date(token.createdAt)}
                </td>
                <td className={adminCell("text-xs")}>
                  {date(token.expiresAt)}
                  {new Date(token.expiresAt) <= new Date() ? (
                    <span className="ml-1 text-danger">{t`(expired)`}</span>
                  ) : null}
                </td>
                <td className={adminCell("text-xs")}>
                  {date(token.lastUsedAt)}
                </td>
                <ActionsCell>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t`Revoke the token ${{ name: token.name }}`}
                    onClick={() => onRevoke(token)}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </ActionsCell>
              </tr>
            ))}
          </tbody>
        </AdminTable>
      ) : (
        <p className="text-muted-foreground">{empty}</p>
      )}
      {fresh ? (
        <ShownOnce
          key={fresh}
          say={t`Copy this token now: it will not be shown again.`}
        >
          <div className="flex gap-2">
            <Input
              readOnly
              aria-label={t`New token`}
              value={fresh}
              onFocus={(event) => event.target.select()}
            />
            <Button
              size="icon"
              variant="outline"
              aria-label={t`Copy the token`}
              onClick={() => copy(fresh, t`Token copied`)}
            >
              <Copy className="h-4 w-4" aria-hidden />
            </Button>
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            onClick={onFreshSeen}
          >
            {t`It's copied`}
          </Button>
        </ShownOnce>
      ) : null}
    </>
  );
}
