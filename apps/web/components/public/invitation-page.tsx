import { Button, Loading, SkeletonText, textLink } from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { offersSignup } from "../auth/auth-page";
import { useRoleLabel } from "../settings/role-label";
import { useLingui } from "@lingui/react/macro";
import { refusedAs, useErrorText } from "../../lib/errors";
import { LoadFailed } from "../shell/load-failed";
import { usePageTab } from "../../lib/page-tab";
import { AuthFrame } from "../auth/auth-frame";

export function InvitationPage({ token }: { token: string }) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const session = useSession();
  const roleLabel = useRoleLabel();
  const preview = useQuery({
    ...api.auth.invitation.queryOptions({ token }),
    retry: false,
    // Accepted, it is gone: no fault to tell whoever has just done so.
    staleTime: "static",
  });
  const instance = useQuery(api.auth.instance.queryOptions());
  const mayCreate =
    instance.data !== undefined &&
    offersSignup({
      policy: instance.data.signup,
      ssoOnly: instance.data.ssoOnly,
      // The invitation's link proves the address: no mail is needed.
      needsMail: false,
    });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const next = `/invite/${token}`;

  async function leaveForInvite() {
    setBusy(true);
    try {
      await trpc.auth.logout.mutate();
      queryClient.clear();
      void navigate({ to: "/login", search: { next }, replace: true });
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }

  async function accept() {
    setError("");
    setBusy(true);
    try {
      const accepted = await trpc.auth.acceptInvitation.mutate({ token });
      await queryClient.invalidateQueries();
      void navigate({
        to: "/b/$baseId",
        params: { baseId: accepted.baseId },
        replace: true,
      });
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }

  usePageTab(
    preview.data
      ? t`Invitation to “${{ name: preview.data.baseName }}”`
      : t`Invitation`,
  );
  // The frame of every page outside the app, as sign-in and reset are.
  return (
    <AuthFrame>
      <h1 className="mb-6 text-display font-semibold">
        {preview.data
          ? t`Invitation to “${{ name: preview.data.baseName }}”`
          : t`Invitation`}
      </h1>
      <div className="flex flex-col gap-4">
        {preview.isLoading ? (
          <Loading>
            <SkeletonText />
          </Loading>
        ) : null}
        {preview.isError ? (
          refusedAs(preview.error, "invalid_invitation") ? (
            <>
              <p role="alert" className="text-sm">
                {t`This invitation does not exist or has expired.`}
              </p>
              <Link className={textLink("text-sm")} to="/login">
                {t`Back to sign-in`}
              </Link>
            </>
          ) : (
            <LoadFailed error={preview.error} />
          )
        ) : null}
        {preview.data ? (
          <>
            <p className="text-sm text-muted-foreground">
              {t`Offered role: ${{ role: roleLabel(preview.data.role) }}. Sent to ${{ email: preview.data.email }}.`}
            </p>
            {session.data ? (
              session.data.email.toLowerCase() ===
              preview.data.email.toLowerCase() ? (
                <Button disabled={busy} onClick={() => void accept()}>
                  {t`Accept the invitation`}
                </Button>
              ) : (
                <div className="flex flex-col gap-2">
                  <p role="status" className="text-sm">
                    {t`This invitation was sent to another address. Sign out, then sign in as ${{ email: preview.data.email }}.`}
                  </p>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void leaveForInvite()}
                  >
                    {t`Sign out`}
                  </Button>
                </div>
              )
            ) : (
              <div className="flex flex-wrap gap-2">
                {mayCreate ? (
                  <Button asChild>
                    <Link to="/signup" search={{ next }}>
                      {t`Create an account`}
                    </Link>
                  </Button>
                ) : null}
                <Button asChild variant={mayCreate ? "outline" : "default"}>
                  <Link to="/login" search={{ next }}>
                    {t`Sign in`}
                  </Link>
                </Button>
              </div>
            )}
          </>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </AuthFrame>
  );
}
