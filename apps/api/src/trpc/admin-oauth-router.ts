/**
 * Applications in Administration (ADR 0094, 0276): register, list, revoke,
 * and let one that introduces itself ask again.
 */
import { isRedirectAddress } from "@tableurdb/core";
import { z } from "zod";
import {
  listOauthClients,
  registerOauthClient,
  restoreApplication,
  revokeOauthClient,
} from "../oauth/clients.js";
import { handle } from "./guard.js";
import { asking, requireInstance } from "./admin-procedure.js";
import { t } from "./init.js";

const redirectUri = z
  .string()
  .trim()
  .min(1)
  .max(2_000)
  .refine(isRedirectAddress, { error: "redirect" });

export const oauthClientsRouter = t.router({
  list: asking({ asks: ["settings.manage"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      return listOauthClients(ctx.db);
    }),
  ),
  create: asking({ asks: ["settings.manage"] })
    .input(
      z
        .object({
          name: z.string().trim().min(1).max(100),
          redirectUris: z.array(redirectUri).min(1).max(20),
        })
        .strict(),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        return registerOauthClient(ctx.db, admin.id, input);
      }),
    ),
  revoke: asking({ asks: ["settings.manage"] })
    .input(z.object({ clientId: z.uuid() }).strict())
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await revokeOauthClient(ctx.db, admin.id, input.clientId);
        return { ok: true as const };
      }),
    ),
  restore: asking({ asks: ["settings.manage"] })
    .input(z.object({ clientId: z.uuid() }).strict())
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await restoreApplication(ctx.db, admin.id, input.clientId);
        return { ok: true as const };
      }),
    ),
});
