import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { usePageTab } from "../../lib/page-tab";
import { trpc, useTRPC } from "../../lib/trpc";
import { InstanceMark } from "../brand/instance-mark";
import { AboutButton } from "../shell/about-dialog";
import { PublicRows } from "./public-view";
import { ASK_LINK, ShareOpened, useShareAccess } from "./share-access";

/**
 * A whole base shared read-only by one link (ROADMAP row 93): each table
 * its creator reads, one at a time, with the fields they see. Nothing is
 * written, copied, or downloaded from here.
 */
export function PublicBase({ token }: { token: string }) {
  const { t } = useLingui();
  const api = useTRPC();
  const share = useShareAccess(token);
  const [tableId, setTableId] = useState<string | null>(null);
  const opened = useQuery({
    ...api.share.openBase.queryOptions({ token, access: share.granted }),
    ...ASK_LINK,
  });
  usePageTab(opened.data?.locked === false ? opened.data.base.name : undefined);

  return (
    <ShareOpened
      opened={opened}
      share={share}
      unlock={() =>
        share.unlock((password) =>
          trpc.share.unlockBase.mutate({ token, password }),
        )
      }
    >
      {(data, access) => {
        const table =
          data.tables.find((item) => item.id === tableId) ?? data.tables[0];
        return (
          <main className="flex h-screen flex-col">
            <header className="flex flex-col gap-2 border-b border-border bg-card px-4 pt-3">
              <div className="flex items-center gap-2">
                <InstanceMark className="h-6 w-6" named />
                <h1 className="truncate font-semibold">{data.base.name}</h1>
                <AboutButton />
              </div>
              <nav
                aria-label={t`Tables`}
                className="flex min-w-0 gap-3 overflow-x-auto"
              >
                {data.tables.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={item.id === table?.id ? "page" : undefined}
                    onClick={() => setTableId(item.id)}
                    className={cn(
                      "shrink-0 border-b-2 px-0.5 py-2 text-sm",
                      item.id === table?.id
                        ? "border-primary font-medium text-foreground"
                        : "border-unseen text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {item.name}
                  </button>
                ))}
              </nav>
            </header>
            {table ? (
              <PublicRows
                key={table.id}
                token={token}
                access={access}
                tableId={table.id}
                columns={table.columns}
                allowCopy={false}
                cards={false}
              />
            ) : (
              <p className="p-10 text-center text-muted-foreground">
                {t`This base has no table to show.`}
              </p>
            )}
          </main>
        );
      }}
    </ShareOpened>
  );
}
