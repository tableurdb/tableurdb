import { LOCALES, LOCALE_ENDONYMS } from "@tableurdb/core";
import {
  Avatar,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSection,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@tableurdb/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Info,
  Languages,
  LogOut,
  Monitor,
  Moon,
  Settings,
  Sun,
  Keyboard,
  ShieldCheck,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useLocale } from "../../lib/i18n";
import { useKeepLanguage, useMayRead } from "../../lib/session";
import { useTheme, type ThemeChoice } from "../../lib/theme";
import { trpc } from "../../lib/trpc";
import { unsentWords } from "../../lib/unsent-words";
import { openAbout } from "./about-dialog";
import { forgetPage } from "./forget-page";
import { leaveGuards } from "./leave-guard-model";
import { openShortcuts } from "./shortcuts-dialog";
import { useLingui } from "@lingui/react/macro";

export function UserMenu({
  user,
}: {
  user: {
    displayName: string;
    email: string;
    isAdmin?: boolean;
    isSupport?: boolean;
    isAuditor?: boolean;
    /** Parts of Administration given apart (ADR 0126). */
    instanceRoles?: readonly string[];
  };
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { theme, setTheme } = useTheme();
  const { locale, setLocale } = useLocale();
  const keepLanguage = useKeepLanguage();
  // Administration opens once the second factor the policy asks for is
  // set up: until then its pages lead back to the account's.
  const reads = useMayRead();
  const themes: Array<[ThemeChoice, string, typeof Sun]> = [
    ["light", t`Light`, Sun],
    ["dark", t`Dark`, Moon],
    ["system", t`System`, Monitor],
  ];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-muted">
        <Avatar name={user.displayName} />
        <span className="truncate text-sm font-medium">{user.displayName}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuSection title={user.email}>
          <DropdownMenuItem onSelect={() => void navigate({ to: "/settings" })}>
            <Settings className="h-4 w-4" aria-hidden />
            {t`Account settings`}
          </DropdownMenuItem>
          {reads &&
          (user.isAdmin ||
            user.isSupport ||
            user.isAuditor ||
            (user.instanceRoles?.length ?? 0) > 0) ? (
            <DropdownMenuItem onSelect={() => void navigate({ to: "/admin" })}>
              <ShieldCheck className="h-4 w-4" aria-hidden />
              {t`Administration`}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={openShortcuts}>
            <Keyboard className="h-4 w-4" aria-hidden />
            {t`Keyboard shortcuts`}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={openAbout}>
            <Info className="h-4 w-4" aria-hidden />
            {t`About TableurDB`}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Sun className="h-4 w-4" aria-hidden />
              {t`Theme`}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {themes.map(([value, label, Icon]) => (
                <DropdownMenuItem key={value} onSelect={() => setTheme(value)}>
                  <Icon className="h-4 w-4" aria-hidden />
                  {label}
                  {theme === value ? (
                    <Check className="ml-auto h-4 w-4" aria-hidden />
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Languages className="h-4 w-4" aria-hidden />
              {t`Language`}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {LOCALES.map((value) => (
                <DropdownMenuItem
                  key={value}
                  onSelect={() => {
                    // Shown at once; one the server does not keep is said.
                    setLocale(value);
                    void keepLanguage(value);
                  }}
                >
                  {LOCALE_ENDONYMS[value]}
                  {locale === value ? (
                    <Check className="ml-auto h-4 w-4" aria-hidden />
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuSection>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={async () => {
            // Asked about while it can still be saved, as by any way out.
            if (!(await leaveGuards.letGo())) return;
            await trpc.auth.logout.mutate();
            unsentWords.forget();
            forgetPage(queryClient);
            void navigate({
              to: "/login",
              replace: true,
              ignoreBlocker: true,
            });
          }}
        >
          <LogOut className="h-4 w-4" aria-hidden />
          {t`Sign out`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
