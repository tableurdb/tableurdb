import { cn, Input, Label, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { findSettings } from "./admin-find";
import type { AdminPage, AdminSection } from "./admin-sections";
import { seekSetting } from "./seek-setting";

/** "page" for the page shown, "true" for the page an address lies under. */
function current(page: AdminPage, pathname: string, here: AdminPage | null) {
  if (pathname === page.to) return "page" as const;
  return here?.to === page.to ? ("true" as const) : undefined;
}

/** A link says where the reader is by `current`, not by the router's match. */
const EXACT = { exact: true, includeSearch: false } as const;

const LINK =
  "flex min-h-8 items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring";

/** The settings a search found on a page, each a link that lands on it. */
function FoundSettings({ page }: { page: AdminPage }) {
  if (!page.settings?.length) return null;
  return (
    <ul className="flex flex-col pb-1 pl-2">
      {page.settings.map((setting) => (
        <li key={setting.id}>
          <Link
            to={page.to}
            hash={setting.id}
            activeOptions={EXACT}
            // Already there, its address does not change.
            onClick={() => seekSetting(setting.id)}
            className={cn(LINK, "min-h-7 text-xs text-foreground")}
          >
            {setting.name}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * Administration's pages in one rail (ADR 0190): each section's name over
 * its pages, a section of one page as a link of its own, so that every
 * page is one click from any other. "Find a setting" keeps the pages
 * whose name, keywords or settings hold what is typed, names the settings
 * found, and Enter opens the first of them. Under 1280 px, where the rail would leave the page's tables
 * too little room beside the app's navigation, it becomes one list to
 * choose from, above the page; the command palette finds a page by the
 * same words.
 */
export function AdminNav(props: {
  sections: readonly AdminSection[];
  pathname: string;
  here: AdminPage | null;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  const pickId = useId();
  const found = findSettings(props.sections, typed);
  // A section keeps its title while a search leaves it one page.
  const titled = new Set(
    props.sections
      .filter((section) => section.pages.length > 1)
      .map((section) => section.id),
  );
  const pages = props.sections.flatMap((section) => section.pages);
  return (
    <>
      {/* Taller than a laptop's screen, it scrolls on its own: sticking to
          the page's top, its last pages stayed under the screen's edge
          however far the page went, a link that Tab reached included. The
          padding keeps the rings clear of the scroll's edges. */}
      <nav
        aria-label={t`Administration`}
        className="sticky top-4 hidden max-h-[calc(100dvh-2rem)] w-52 shrink-0 flex-col gap-3 overflow-y-auto overscroll-contain p-0.5 xl:flex"
      >
        <Input
          type="search"
          aria-label={t`Find a setting`}
          placeholder={t`Find a setting`}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            // Enter opens the first page found, at the setting if one is.
            const first = found[0]?.pages[0];
            if (event.key === "Enter" && typed.trim() && first) {
              event.preventDefault();
              setTyped("");
              const setting = first.settings?.[0]?.id;
              void navigate({ to: first.to, hash: setting });
              if (setting) seekSetting(setting);
            }
          }}
          className="h-8 shrink-0"
        />
        {found.length === 0 ? (
          <p role="status" className="px-2 text-xs text-muted-foreground">
            {t`No setting matches.`}
          </p>
        ) : null}
        <ul className="flex flex-col gap-3">
          {found.map((section) => {
            const Icon = section.icon;
            if (!titled.has(section.id)) {
              const [page] = section.pages;
              if (!page) return null;
              const shown = current(page, props.pathname, props.here);
              return (
                <li key={section.id}>
                  <Link
                    to={page.to}
                    activeOptions={EXACT}
                    aria-current={shown}
                    className={cn(
                      LINK,
                      shown ? "bg-marked font-medium" : "text-muted-foreground",
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden />
                    {section.label}
                  </Link>
                  <FoundSettings page={page} />
                </li>
              );
            }
            const titleId = `${pickId}-${section.id}`;
            return (
              <li key={section.id}>
                <div role="group" aria-labelledby={titleId}>
                  <p
                    id={titleId}
                    className="flex items-center gap-2 px-2 pb-1 text-xs font-medium text-foreground"
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden />
                    {section.label}
                  </p>
                  <ul className="flex flex-col border-l border-rule pl-2 ml-4">
                    {section.pages.map((page) => {
                      const shown = current(page, props.pathname, props.here);
                      return (
                        <li key={page.to}>
                          <Link
                            to={page.to}
                            activeOptions={EXACT}
                            aria-current={shown}
                            className={cn(
                              LINK,
                              shown
                                ? "bg-marked font-medium"
                                : "text-muted-foreground",
                            )}
                          >
                            {page.label}
                          </Link>
                          <FoundSettings page={page} />
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </li>
            );
          })}
        </ul>
      </nav>
      <nav
        aria-label={t`Administration`}
        className="flex flex-col gap-1.5 sm:max-w-sm xl:hidden"
      >
        <Label htmlFor={pickId}>{t`Page of Administration`}</Label>
        <Select
          id={pickId}
          value={props.here?.to ?? ""}
          onChange={(event) => {
            const page = pages.find((item) => item.to === event.target.value);
            if (page) void navigate({ to: page.to });
          }}
        >
          {props.sections.map((section) => {
            const [first] = section.pages;
            if (!titled.has(section.id)) {
              return first ? (
                <option key={section.id} value={first.to}>
                  {section.label}
                </option>
              ) : null;
            }
            return (
              <optgroup key={section.id} label={section.label}>
                {section.pages.map((page) => (
                  <option key={page.to} value={page.to}>
                    {page.label}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </Select>
      </nav>
    </>
  );
}
