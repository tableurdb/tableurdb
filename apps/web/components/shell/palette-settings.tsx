import { CommandGroup, CommandItem, useCommandSearch } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import type { AdminSection } from "../admin/admin-sections";
import { seekSetting } from "../admin/seek-setting";

/**
 * The settings of Administration by their own names, once something is
 * typed: there are too many to list to someone who has not begun to look.
 */
export function PaletteSettings(props: {
  sections: readonly AdminSection[];
  go: (navigation: () => Promise<void>) => void;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const typed = useCommandSearch();
  if (!typed.trim() || props.sections.length === 0) return null;
  return (
    <CommandGroup heading={t`Settings`}>
      {props.sections.flatMap((section) =>
        section.pages.flatMap((page) =>
          (page.settings ?? []).map((setting) => (
            <CommandItem
              key={setting.id}
              value={`${setting.name} ${page.label}`}
              onSelect={() =>
                props.go(async () => {
                  await navigate({ to: page.to, hash: setting.id });
                  seekSetting(setting.id);
                })
              }
            >
              <section.icon className="h-4 w-4 opacity-70" aria-hidden />
              <span>{setting.name}</span>
              <span className="ml-auto text-xs text-muted-foreground">
                {page.label}
              </span>
            </CommandItem>
          )),
        ),
      )}
    </CommandGroup>
  );
}
