import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  Dialog,
  DialogContent,
  Kbd,
} from "@tableurdb/ui";
import {
  Database,
  Keyboard,
  LayoutDashboard,
  Monitor,
  Moon,
  Settings,
  Sun,
  Table2,
  Workflow,
} from "lucide-react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { onceDialogCloses } from "../../lib/dialog-focus";
import { useCatalog } from "../../lib/session";
import { useTheme } from "../../lib/theme";
import { tableAddress } from "../../lib/table-address";
import { useLingui } from "@lingui/react/macro";
import { useAdminSections } from "../admin/admin-sections";
import { PaletteResults } from "./palette-rows";
import { PaletteSettings } from "./palette-settings";
import { PaletteViews } from "./palette-views";
import { useReadScreenActions } from "./screen-actions";
import {
  shortcutKeys,
  useShortcutList,
  type ShortcutId,
} from "./shortcut-list";
import { openShortcuts } from "./shortcuts-dialog";

const OPEN_EVENT = "tdb:command-palette";

export function openCommandPalette(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function CommandPalette() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const adminSections = useAdminSections();
  // The base on screen, for its settings, its dashboards and its views.
  const { baseId, tableId } = useParams({ strict: false });
  const base = (catalog.data ?? []).find((item) => item.id === baseId);
  const { setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const shortcuts = useShortcutList();
  // What the screen on view offers, read as the palette opens.
  const readScreen = useReadScreenActions();
  const screen = open ? readScreen() : [];
  const keysOf = (id: ShortcutId | undefined) => {
    const keys = id ? shortcutKeys(shortcuts, id) : undefined;
    return keys ? (
      <span className="ml-auto flex shrink-0 gap-1">
        {keys.map((key) => (
          <Kbd key={key}>{key}</Kbd>
        ))}
      </span>
    ) : null;
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, []);
  /** Closes the palette, then runs the navigation it was opened for. */
  const go = (navigation: () => Promise<void>) => {
    setOpen(false);
    void navigation();
  };
  /**
   * Closes the palette, then runs a screen's action once the palette has
   * given the keyboard back: a menu or a popover it opens takes it next.
   */
  const act = (run: () => void) => {
    setOpen(false);
    onceDialogCloses(run);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        disposable
        title={t`Go to…`}
        className="[&>div:last-child]:p-0"
      >
        <Command loop>
          <CommandInput
            placeholder={t`Table, view, base, row, or action`}
            autoFocus
          />
          <PaletteResults
            baseId={base?.id}
            searches={(catalog.data ?? []).some(
              (item) => item.tables.length > 0,
            )}
            go={go}
          >
            {screen.length > 0 ? (
              <CommandGroup heading={t`On this screen`}>
                {screen.map((action) => (
                  <CommandItem
                    key={action.id}
                    value={`${action.label} ${action.keywords ?? ""}`}
                    onSelect={() => act(action.run)}
                  >
                    <action.icon className="h-4 w-4 opacity-70" aria-hidden />
                    <span>{action.label}</span>
                    {keysOf(action.shortcut)}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            <CommandGroup heading={t`Tables`}>
              {(catalog.data ?? []).flatMap((base) =>
                base.tables.map((table) => (
                  <CommandItem
                    key={table.id}
                    value={`${base.name} ${table.name}`}
                    onSelect={() =>
                      go(() =>
                        navigate({
                          to: "/b/$baseId/t/$tableId/{-$viewId}",
                          params: tableAddress(base.id, table.id),
                        }),
                      )
                    }
                  >
                    <Table2 className="h-4 w-4 opacity-70" aria-hidden />
                    <span>{table.name}</span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {base.name}
                    </span>
                  </CommandItem>
                )),
              )}
            </CommandGroup>
            {open && base ? (
              <PaletteViews base={base} tableId={tableId} go={go} />
            ) : null}
            <CommandGroup heading={t`Bases`}>
              {(catalog.data ?? []).map((base) => (
                <CommandItem
                  key={base.id}
                  value={`base ${base.name}`}
                  about={base.description ?? undefined}
                  onSelect={() =>
                    go(() =>
                      navigate({
                        to: "/b/$baseId",
                        params: { baseId: base.id },
                      }),
                    )
                  }
                >
                  <Database className="h-4 w-4 opacity-70" aria-hidden />
                  {base.name}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading={t`Actions`}>
              <CommandItem
                value="settings réglages"
                onSelect={() => go(() => navigate({ to: "/settings" }))}
              >
                <Settings className="h-4 w-4 opacity-70" aria-hidden />
                {t`Account settings`}
              </CommandItem>
              {base ? (
                <CommandItem
                  value={`dashboards tableaux de bord ${base.name}`}
                  onSelect={() =>
                    go(() =>
                      navigate({
                        to: "/b/$baseId/dashboards",
                        params: { baseId: base.id },
                      }),
                    )
                  }
                >
                  <LayoutDashboard className="h-4 w-4 opacity-70" aria-hidden />
                  {t`Dashboards of ${{ name: base.name }}`}
                </CommandItem>
              ) : null}
              {base ? (
                <CommandItem
                  value={`diagram diagramme schéma tables links liens ${base.name}`}
                  onSelect={() =>
                    go(() =>
                      navigate({
                        to: "/b/$baseId/diagram",
                        params: { baseId: base.id },
                      }),
                    )
                  }
                >
                  <Workflow className="h-4 w-4 opacity-70" aria-hidden />
                  {t`Tables and links of ${{ name: base.name }}`}
                </CommandItem>
              ) : null}
              {/* As the navigation's menu of a base, to all its readers. */}
              {base ? (
                <CommandItem
                  value={`settings réglages sharing partage members access accès membres ${base.name}`}
                  onSelect={() =>
                    go(() =>
                      navigate({
                        to: "/b/$baseId/settings",
                        params: { baseId: base.id },
                      }),
                    )
                  }
                >
                  <Settings className="h-4 w-4 opacity-70" aria-hidden />
                  {t`Settings and sharing of ${{ name: base.name }}`}
                </CommandItem>
              ) : null}
              <CommandItem
                value="keyboard shortcuts help clavier raccourcis aide"
                onSelect={() => act(openShortcuts)}
              >
                <Keyboard className="h-4 w-4 opacity-70" aria-hidden />
                {t`Keyboard shortcuts`}
                {keysOf("help")}
              </CommandItem>
              <CommandItem
                value="theme dark sombre"
                onSelect={() => {
                  setTheme("dark");
                  setOpen(false);
                }}
              >
                <Moon className="h-4 w-4 opacity-70" aria-hidden />
                {t`Dark theme`}
              </CommandItem>
              <CommandItem
                value="theme light clair"
                onSelect={() => {
                  setTheme("light");
                  setOpen(false);
                }}
              >
                <Sun className="h-4 w-4 opacity-70" aria-hidden />
                {t`Light theme`}
              </CommandItem>
              <CommandItem
                value="theme system système"
                onSelect={() => {
                  setTheme("system");
                  setOpen(false);
                }}
              >
                <Monitor className="h-4 w-4 opacity-70" aria-hidden />
                {t`System theme`}
              </CommandItem>
            </CommandGroup>
            {adminSections.length > 0 ? (
              <CommandGroup heading={t`Administration`}>
                {adminSections.flatMap((section) =>
                  section.pages.map((page) => (
                    <CommandItem
                      key={page.to}
                      value={`administration admin ${section.label} ${page.label} ${page.keywords ?? ""}`}
                      onSelect={() => go(() => navigate({ to: page.to }))}
                    >
                      <section.icon
                        className="h-4 w-4 opacity-70"
                        aria-hidden
                      />
                      {section.pages.length > 1
                        ? `${section.label} · ${page.label}`
                        : section.label}
                    </CommandItem>
                  )),
                )}
              </CommandGroup>
            ) : null}
            <PaletteSettings sections={adminSections} go={go} />
          </PaletteResults>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
