/**
 * What a page saves and switches of a table's automations, one after another:
 * each goes on from what the one before it left. A save is refused once
 * someone else saved the same automation (ADR 0311), and never for what this
 * page did of it itself, its answer late or lost.
 */
import {
  canonicalJson,
  updateAutomationInputSchema,
  withoutScriptMarks,
} from "@tableurdb/core";
import type { RouterInputs, RouterOutputs } from "../../lib/trpc";
import { Unheard } from "../../lib/unheard";
import { saveQueue } from "./view-patch";

type Listed = RouterOutputs["automations"]["list"]["automations"][number];
type Written = RouterInputs["automations"]["update"];

/** What one is and does, as the server writes it, its switch left out. */
function saysOf(automation: Written): string {
  const secrets = automation.secrets?.map(({ name, host }) => ({ name, host }));
  const sent = { ...automation, secrets };
  const written = updateAutomationInputSchema.safeParse(sent).data;
  if (!written) return canonicalJson(sent);
  return canonicalJson({
    name: written.name,
    description: written.description,
    trigger: written.trigger,
    actions: withoutScriptMarks(written.actions),
    secrets: written.secrets,
  });
}

const listedSays = ({ id, description, ...listed }: Listed) =>
  saysOf({
    automationId: id,
    name: listed.name,
    description: description ?? "",
    trigger: listed.trigger,
    actions: listed.actions,
    secrets: listed.secrets,
  });

/** What an automation says, and when it was so saved. */
type State = { was: string; says: string };

export class AutomationSaves {
  private readonly inTurn = saveQueue();
  /** When one was saved before this page changed it, and since it did. */
  private readonly since = new Map<string, string>();
  /** What this page last saved of each: the list may not have it yet. */
  private readonly last = new Map<string, State>();
  /** From when each of these changes was, and what the automation then says. */
  private readonly unheard = new Unheard<State>();

  /**
   * Saves one whole, in place of the one its editor was `opened` on, as this
   * page left it since. `write` is told when that one was saved.
   */
  save<Saved extends { updatedAt: string }>(
    body: Written,
    opened: string,
    read: () => Promise<Listed | undefined>,
    write: (from: string) => Promise<Saved>,
  ): Promise<Saved> {
    const id = body.automationId;
    return this.inTurn(async () => {
      const made = await this.unheard.made(
        id,
        read,
        ({ says }, now) => now !== undefined && listedSays(now) === says,
      );
      for (const { was } of made?.changes ?? []) {
        if (made?.now) this.went(was, made.now.updatedAt);
      }
      let was = opened;
      for (const [before, after] of this.since) {
        if (before === was) was = after;
      }
      const sent = { was, says: saysOf(body) };
      const saved = await this.unheard.send(id, sent, () => write(was));
      this.unheard.settle(id);
      this.last.set(id, { was: saved.updatedAt, says: sent.says });
      return saved;
    });
  }

  /** Switches one on or off, as it is listed. */
  switch(
    listed: Listed,
    write: () => Promise<{ was: string; updatedAt: string }>,
  ): Promise<void> {
    const { id } = listed;
    return this.inTurn(async () => {
      const last = this.last.get(id);
      const now =
        last && last.was > listed.updatedAt
          ? last
          : { was: listed.updatedAt, says: listedSays(listed) };
      const { was, updatedAt } = await this.unheard.send(id, now, write);
      this.went(was, updatedAt);
    });
  }

  /** The newest last: what is followed from one to the next ends on it. */
  private went(was: string, now: string): void {
    this.since.delete(was);
    this.since.set(was, now);
  }
}
