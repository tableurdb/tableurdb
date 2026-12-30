import { describe, expect, it } from "vitest";
import {
  PERSON_EVENT_CATALOG,
  PERSON_EVENTS,
  channelIsOptional,
  personChannelsSchema,
  personEvent,
  withRequiredChannels,
} from "./person-events";

describe("person event catalogue", () => {
  it("lets a person turn off what is not required, and only that", () => {
    expect(channelIsOptional("mention", "email_immediate")).toBe(true);
    expect(channelIsOptional("password_changed", "email_immediate")).toBe(
      false,
    );
    expect(channelIsOptional("password_changed", "email_daily")).toBe(true);
  });

  it("names every event once", () => {
    expect(PERSON_EVENT_CATALOG.map((event) => event.id).sort()).toEqual(
      [...PERSON_EVENTS].sort(),
    );
  });

  it("keeps security and emergency notices on immediate email", () => {
    for (const id of [
      "locked",
      "password_changed",
      "factors_removed",
      "sso_linked",
      "inactive_soon",
      "inactive_disabled",
      "admin_access",
      "acting_as",
      "acting_as_bases",
    ] as const) {
      expect(personEvent(id).required).toContain("email_immediate");
    }
  });

  it("forces required channels back onto a cleared choice", () => {
    expect(withRequiredChannels("password_changed", [])).toEqual([
      "email_immediate",
    ]);
    expect(withRequiredChannels("mention", [])).toEqual([]);
    expect(withRequiredChannels("admin_access", ["in_app"])).toEqual([
      "email_immediate",
      "in_app",
    ]);
  });

  it("keeps each channel a person chooses once, in the order chosen", () => {
    expect(
      personChannelsSchema.parse(["in_app", "email_daily", "in_app"]),
    ).toEqual(["in_app", "email_daily"]);
  });
});

describe("each person event, whole", () => {
  it("says, for each event, what stays on, what is on at first, and whether a base mutes it", () => {
    const AT_ONCE = ["in_app", "email_immediate"];
    const MAIL = ["email_immediate"];
    const work = { required: [], defaults: AT_ONCE, scoped: true };
    const personal = { required: [], defaults: AT_ONCE, scoped: false };
    const safety = { required: MAIL, defaults: MAIL, scoped: false };
    expect(
      Object.fromEntries(
        PERSON_EVENT_CATALOG.map(({ id, ...rest }) => [id, rest]),
      ),
    ).toEqual({
      mention: work,
      reply: work,
      assigned: work,
      automation: work,
      automation_failed: work,
      webhook_disabled: work,
      webhook_failing: work,
      author_gone: work,
      row_changed: work,
      proposal: work,
      restore_point_failed: work,
      role_given: work,
      owner_named: work,
      role_ending: personal,
      access_review: personal,
      account_locked: personal,
      admin_access: { required: MAIL, defaults: AT_ONCE, scoped: true },
      acting_as: { required: MAIL, defaults: AT_ONCE, scoped: false },
      acting_as_bases: { required: MAIL, defaults: AT_ONCE, scoped: false },
      password_changed: safety,
      factors_removed: safety,
      factor_added: safety,
      sso_linked: safety,
      locked: safety,
      inactive_soon: safety,
      inactive_disabled: safety,
    });
  });

  it("knows no event the catalogue lacks", () => {
    expect(() => personEvent("nope" as (typeof PERSON_EVENTS)[number])).toThrow(
      "unknown person event: nope",
    );
  });
});
