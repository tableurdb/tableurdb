import { Button, Checkbox, Input, Label, notice, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { useSubmitGuard } from "../../lib/submit-guard";
import { useTRPC } from "../../lib/trpc";
import { parseEmbedSites } from "./link-change";
import { LinkLives } from "./link-lives";
import { MadeLink } from "./made-link";
import { SignedInOnly } from "./signed-in-only";

/** What is asked of a new public link, as it is sent. */
type NewLink = {
  password: string | undefined;
  /** The longest the instance allows, when nothing is said. */
  expiresInDays: number | undefined;
  signedInOnly: boolean;
  allowCopy: boolean;
  embedOrigins: string[];
};

/**
 * Makes a public link that a site may show: its password, its end, who it
 * opens for and where. Its address is then shown, this once.
 */
export function NewLinkForm({
  opens,
  oncePerPerson,
  title,
  make,
}: {
  opens: "form" | "row" | "rows" | "figures";
  /** Its form takes one answer from each person, and so asks who answers. */
  oncePerPerson?: boolean;
  /** The title of the frame a site shows it in. */
  title: string;
  /** Makes it, and answers its address in the app. */
  make: (asked: NewLink) => Promise<string>;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  // The instance's rule for public links (ADR 0043).
  const instance = useQuery(api.auth.instance.queryOptions());
  const links = instance.data?.publicLinks ?? "allowed";
  const signInAsked = links === "signed_in";
  const [password, setPassword] = useState("");
  const [days, setDays] = useState("");
  const [allowCopy, setAllowCopy] = useState(false);
  const [signedInOnly, setSignedInOnly] = useState(false);
  const [sites, setSites] = useState("");
  const [made, setMade] = useState<{ link: string; framed: boolean }>();
  const [refusal, setRefusal] = useState("");
  const creating = useSubmitGuard();
  if (links === "off") {
    return (
      <p role="status" className={notice()}>
        {t`An administrator turned public links off on this instance. Links made before no longer open.`}
      </p>
    );
  }
  return (
    <>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const embedOrigins = parseEmbedSites(sites);
          const asked = {
            password: password || undefined,
            expiresInDays: days ? Number(days) : undefined,
            allowCopy,
            signedInOnly: signedInOnly || signInAsked,
            embedOrigins,
          };
          void creating.guard(async () => {
            setRefusal("");
            try {
              const path = await make(asked);
              setMade({
                link: window.location.origin + path,
                framed: embedOrigins.length > 0,
              });
              setPassword("");
              setSites("");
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
          askedBy={signInAsked ? "instance" : oncePerPerson ? "form" : null}
          form={opens === "form" || opens === "row"}
          onChange={setSignedInOnly}
        />
        {opens === "rows" ? (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={allowCopy}
              onChange={(event) => setAllowCopy(event.target.checked)}
            />
            {t`Allow copying the data`}
          </label>
        ) : null}
        {/* A link to a row is sent to someone: no site shows it. */}
        {opens === "row" ? null : (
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
        )}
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
      {made ? (
        <div className="mt-3">
          <MadeLink
            link={made.link}
            embeddedAs={made.framed ? title : undefined}
            sized={opens !== "rows"}
          />
        </div>
      ) : null}
    </>
  );
}
