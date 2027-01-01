/**
 * SCIM 2.0 (RFC 7643, RFC 7644), the part an identity provider needs to
 * keep accounts and groups (ADR 0038): parsing what it sends, and the
 * resources TableurDB answers with. No database here.
 */
import { ceilingOf } from "./limits";
import { z } from "zod";
import { madeNames } from "./made-names";
import { labelSchema, onOneLine, tidyLabel } from "./names";
import {
  attributeValueSchema,
  plainLowerCase,
  providedAddress,
} from "./sign-on-claims";

const SCIM_USER = "urn:ietf:params:scim:schemas:core:2.0:User";
const SCIM_GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";
/** SCIM's enterprise extension of a user (RFC 7643, §4.3). */
const SCIM_ENTERPRISE =
  "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
/**
 * The texts of the enterprise extension an attribute of a person may be
 * bound to (ADR 0142): where a person works, not who they report to.
 */
export const SCIM_ENTERPRISE_FIELDS = [
  "department",
  "division",
  "organization",
  "costCenter",
] as const;
export type ScimEnterpriseField = (typeof SCIM_ENTERPRISE_FIELDS)[number];
/** What a provider says of the enterprise fields: null for none. */
export type ScimEnterprise = Record<ScimEnterpriseField, string | null>;
const SCIM_LIST = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
export const SCIM_PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const SCIM_ERROR = "urn:ietf:params:scim:api:messages:2.0:Error";
const SCIM_CONFIG =
  "urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig";
const SCIM_RESOURCE_TYPE = "urn:ietf:params:scim:schemas:core:2.0:ResourceType";
const SCIM_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Schema";

/** Results one page of a list holds, at most. */
const SCIM_MAX_PAGE = ceilingOf("scim.page_rows");
/** Members one group holds, at most. */
const SCIM_MAX_MEMBERS = ceilingOf("scim.group_members");

type ScimErrorType =
  | "invalidFilter"
  | "invalidPath"
  | "invalidSyntax"
  | "invalidValue"
  | "mutability"
  | "noTarget"
  | "uniqueness";

/** An answer SCIM defines: a status, and a type for a 400 or a 409. */
export class ScimError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly scimType?: ScimErrorType,
  ) {
    super(message);
    this.name = "ScimError";
  }
}

export function scimErrorBody(error: ScimError) {
  return {
    schemas: [SCIM_ERROR],
    status: String(error.status),
    ...(error.scimType ? { scimType: error.scimType } : {}),
    detail: error.message,
  };
}

const invalid = (message: string, type: ScimErrorType = "invalidValue") =>
  new ScimError(400, message, type);

/**
 * An attribute as it is named alone. A client may write its schema before
 * it (RFC 7644, section 3.10), in any case: `urn:…:User:active`.
 */
function bareAttribute(path: string, schema: string): string {
  const named = path.trim();
  const prefix = `${schema}:`;
  return named.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase()
    ? named.slice(prefix.length)
    : named;
}

/* ------------------------------------------------------------------ */
/* Filters                                                             */
/* ------------------------------------------------------------------ */

/** The attributes a list can be filtered on, by resource. */
const FILTERABLE = {
  user: new Map([
    ["id", "id"],
    ["username", "userName"],
    ["externalid", "externalId"],
    ["emails", "email"],
    ["emails.value", "email"],
    ['emails[type eq "work"].value', "email"],
    ["displayname", "displayName"],
  ]),
  group: new Map([
    ["id", "id"],
    ["externalid", "externalId"],
    ["displayname", "displayName"],
    ["members", "member"],
    ["members.value", "member"],
  ]),
} as const;

export type ScimFilter = { attribute: string; value: string };

/**
 * A list filter: one `attribute eq "value"`, what providers send to find a
 * resource before creating it. Anything else is refused, not ignored.
 */
export function parseScimFilter(
  resource: "user" | "group",
  filter: string | undefined,
): ScimFilter | null {
  if (filter === undefined || filter.trim() === "") return null;
  const match =
    /^([A-Za-z][\w.]*(?:\[\s*type\s+eq\s+"work"\s*\]\.value)?)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(
      bareAttribute(filter, resource === "user" ? SCIM_USER : SCIM_GROUP),
    );
  if (!match)
    throw invalid(
      'Only `attribute eq "value"` filters are supported',
      "invalidFilter",
    );
  const name = (match[1] ?? "").toLowerCase().replace(/\s+/g, " ");
  const attribute = FILTERABLE[resource].get(name);
  if (!attribute)
    throw invalid(
      `Unknown filter attribute: ${match[1] ?? ""}`,
      "invalidFilter",
    );
  const value = (match[2] ?? "").replace(/\\(.)/g, "$1");
  return { attribute, value };
}

/**
 * A page: SCIM counts from 1; `count` 0 asks for the total only. A start
 * past what a number holds exactly is no row's place.
 */
export function scimPage(query: { startIndex?: unknown; count?: unknown }): {
  offset: number;
  limit: number;
  startIndex: number;
} {
  const number = (value: unknown, fallback: number) => {
    const parsed = typeof value === "string" ? Number(value) : Number.NaN;
    return Number.isInteger(parsed) ? parsed : fallback;
  };
  const startIndex = Math.max(1, number(query.startIndex, 1));
  if (!Number.isSafeInteger(startIndex)) throw invalid("Invalid startIndex");
  const limit = Math.min(SCIM_MAX_PAGE, Math.max(0, number(query.count, 100)));
  return { offset: startIndex - 1, limit, startIndex };
}

export function scimList(
  resources: readonly unknown[],
  total: number,
  startIndex: number,
) {
  return {
    schemas: [SCIM_LIST],
    totalResults: total,
    startIndex,
    itemsPerPage: resources.length,
    Resources: resources,
  };
}

/* ------------------------------------------------------------------ */
/* Users                                                               */
/* ------------------------------------------------------------------ */

/** A boolean as providers send it: `true`, or the text "True". */
const flagSchema = z.union([
  z.boolean(),
  z
    .string()
    .regex(/^(true|false)$/i)
    .transform((text) => text.toLowerCase() === "true"),
]);

const textSchema = z.string().trim().max(1_000);

const userBodySchema = z
  .object({
    userName: textSchema.min(1),
    externalId: textSchema.optional().nullable(),
    displayName: textSchema.optional().nullable(),
    name: z
      .object({
        formatted: textSchema.optional().nullable(),
        givenName: textSchema.optional().nullable(),
        familyName: textSchema.optional().nullable(),
      })
      .loose()
      .optional()
      .nullable(),
    emails: z
      .array(
        z
          .object({
            value: textSchema,
            primary: flagSchema.optional(),
            type: z.string().optional(),
          })
          .loose(),
      )
      .max(20)
      .optional()
      .nullable(),
    active: flagSchema.optional(),
  })
  .loose();

/** An account as SCIM sees it; `email` is how TableurDB knows it. */
export type ScimUserState = {
  userName: string;
  email: string;
  displayName: string;
  externalId: string | null;
  active: boolean;
  /** The parts of the name the provider gave, which it changes one by one. */
  givenName: string | null;
  familyName: string | null;
  /** The enterprise extension's fields, as the instance keeps them (ADR 0142). */
  enterprise: ScimEnterprise;
};

/** No enterprise field said. */
export const NO_ENTERPRISE: ScimEnterprise = {
  department: null,
  division: null,
  organization: null,
  costCenter: null,
};

/**
 * An enterprise field as kept: a text on one line, null when empty. It is
 * a value of an account's attribute (ADR 0142), held to what one is
 * whoever sets it: a text an account could not hold says nothing, and is
 * never cut, since its beginning may be another department's name.
 */
function enterpriseText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = attributeValueSchema.safeParse(onOneLine(value));
  return text.success ? text.data : null;
}

/** The enterprise extension of a user's body: every field, null where absent. */
function enterpriseOf(body: Record<string, unknown>): ScimEnterprise {
  const raw = body[SCIM_ENTERPRISE];
  const extension =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(
    SCIM_ENTERPRISE_FIELDS.map((field) => [
      field,
      enterpriseText(extension[field]),
    ]),
  ) as ScimEnterprise;
}

/** A part of a name as it is kept: on one line, and null when empty. */
function namePart(text: string | null | undefined): string | null {
  return tidyLabel(text ?? "") || null;
}

/**
 * The parts of a name, for a provider that changes one of them. An account
 * made before they were kept has its display name alone: its last word is
 * taken for the family name.
 */
function heldParts(state: ScimUserState): {
  given: string | null;
  family: string | null;
} {
  if (state.givenName !== null || state.familyName !== null) {
    return { given: state.givenName, family: state.familyName };
  }
  const words = state.displayName.trim().split(/\s+/);
  const family = words.length > 1 ? (words.pop() ?? null) : null;
  return { given: namePart(words.join(" ")), family };
}

/**
 * A display name TableurDB accepts, from the provider's words, then from
 * the address; `unnamed` when neither gives one.
 */
export function scimDisplayName(
  raw: string | null | undefined,
  email: string,
  unnamed: string = madeNames().account,
): string {
  for (const candidate of [raw ?? "", email.split("@")[0] ?? ""]) {
    const name = tidyLabel(candidate);
    if (labelSchema.safeParse(name).success) return name;
  }
  return unnamed;
}

type ScimEmail = { value: string; primary?: unknown; type?: unknown };

/** The one said to be the account's main address, or its work one. */
function mainEmail(emails: readonly ScimEmail[]): ScimEmail | undefined {
  return (
    emails.find((item) => flagSchema.safeParse(item.primary).data === true) ??
    emails.find(
      (item) =>
        typeof item.type === "string" && item.type.toLowerCase() === "work",
    )
  );
}

/**
 * The first of these texts that is an address, or the one the account has:
 * some have one from older versions that a sign-up would refuse.
 */
function addressIn(
  texts: readonly (string | undefined)[],
  current?: ScimUserState,
): string | null {
  for (const text of texts) {
    if (text === undefined) continue;
    if (plainLowerCase(text.trim()) === current?.email) return current.email;
    const email = providedAddress(text);
    if (email) return email;
  }
  return null;
}

/** A user as a provider creates or replaces it. */
export function parseScimUser(
  body: unknown,
  current?: ScimUserState,
): ScimUserState {
  const parsed = userBodySchema.safeParse(body);
  if (!parsed.success) throw invalid("Invalid user", "invalidSyntax");
  const user = parsed.data;
  const active = user.active ?? current?.active ?? true;
  const emails = user.emails ?? [];
  const chosen = mainEmail(emails) ?? emails[0];
  // An account is closed whatever address comes with that: it keeps its own.
  const email =
    addressIn([chosen?.value, user.userName], current) ??
    (active ? null : current?.email);
  if (!email) {
    throw invalid(
      "The user needs an email address: a primary email or an email as userName",
    );
  }
  const name = user.name;
  const given = [name?.givenName, name?.familyName].filter(Boolean).join(" ");
  return {
    userName: user.userName,
    email,
    displayName: scimDisplayName(
      user.displayName || name?.formatted || given || current?.displayName,
      email,
    ),
    externalId: user.externalId ?? null,
    active,
    givenName: name ? namePart(name.givenName) : (current?.givenName ?? null),
    familyName: name
      ? namePart(name.familyName)
      : (current?.familyName ?? null),
    // A user replaced whole says each field: one it leaves out has none.
    enterprise: enterpriseOf(user),
  };
}

const scimPatchSchema = z
  .object({
    schemas: z.array(z.string()).refine((list) => list.includes(SCIM_PATCH)),
    Operations: z
      .array(
        z
          .object({
            op: z
              .string()
              .transform((op) => op.toLowerCase())
              .pipe(z.enum(["add", "replace", "remove"])),
            path: z.string().max(500).optional(),
            value: z.unknown().optional(),
          })
          .loose(),
      )
      .min(1)
      .max(1_000),
  })
  .loose();

export type ScimPatchOperation = z.infer<
  typeof scimPatchSchema
>["Operations"][number];

export function parseScimPatch(body: unknown): ScimPatchOperation[] {
  const parsed = scimPatchSchema.safeParse(body);
  if (!parsed.success) throw invalid("Invalid PatchOp", "invalidSyntax");
  return parsed.data.Operations;
}

/** The addresses an operation's value holds: texts, or `{ value }`. */
function patchedEmails(value: unknown): ScimEmail[] {
  return (Array.isArray(value) ? value : [value]).flatMap((item: unknown) => {
    if (typeof item === "string") return [{ value: item }];
    const email = item as ScimEmail | null | undefined;
    return typeof email === "object" && typeof email?.value === "string"
      ? [email]
      : [];
  });
}

const textValue = (value: unknown, path: string): string => {
  if (typeof value === "string") return value.trim();
  throw invalid(`${path} takes a text`);
};

/**
 * The paths of the address TableurDB keeps: the work one or the main one, as
 * a client chooses to say it (RFC 7644, section 3.5.2), whole or its value.
 */
const MAIN_EMAIL =
  /^emails(?:\[ ?(?:type eq "work"|primary eq "?true"?)(?: and (?:type eq "work"|primary eq "?true"?))* ?\])?(?:\.value)?$/;

/** What an account cannot be without. */
function isRequiredPath(path: string): boolean {
  return path === "active" || path === "username" || MAIN_EMAIL.test(path);
}

/** Applies a user PatchOp's operations, in order, to what the account is. */
export function patchScimUser(
  current: ScimUserState,
  operations: readonly ScimPatchOperation[],
): ScimUserState {
  const next = { ...current };
  // Whether the address set is one, asked once all have run: an account is
  // closed whatever comes with that.
  const address = { fit: true };
  // Name parts an operation set, put together once all have run.
  const names: {
    display?: string;
    given?: string | null;
    family?: string | null;
  } = {};
  const set = (rawPath: string, value: unknown, op: string) => {
    const path = bareAttribute(rawPath, SCIM_USER)
      .toLowerCase()
      .replace(/\s+/g, " ");
    const enterprise = SCIM_ENTERPRISE.toLowerCase();
    if (path === enterprise) {
      // The extension whole: each field it holds, as its own path.
      if (op === "remove") next.enterprise = { ...NO_ENTERPRISE };
      else if (value && typeof value === "object") {
        for (const [key, item] of Object.entries(
          value as Record<string, unknown>,
        )) {
          set(`${SCIM_ENTERPRISE}:${key}`, item, op);
        }
      }
      return;
    }
    if (path.startsWith(`${enterprise}:`)) {
      const field = SCIM_ENTERPRISE_FIELDS.find(
        (name) => name.toLowerCase() === path.slice(enterprise.length + 1),
      );
      // A field TableurDB does not keep (a manager, a number) is let go.
      if (field) {
        next.enterprise = {
          ...next.enterprise,
          [field]: op === "remove" ? null : enterpriseText(value),
        };
      }
      return;
    }
    if (op === "remove") {
      if (path === "externalid") next.externalId = null;
      else if (path === "name.givenname") names.given = null;
      else if (path === "name.familyname") names.family = null;
      else if (isRequiredPath(path)) {
        throw invalid(`${rawPath} cannot be removed`, "mutability");
      }
      // Other attributes are not kept: nothing to remove.
      return;
    }
    if (MAIN_EMAIL.test(path)) {
      const emails = patchedEmails(value);
      const main = mainEmail(emails);
      // An address added beside the account's own, another of its kinds:
      // TableurDB keeps one, and it stays. One the path chose is the one.
      const chosen = path.includes("[");
      if (op === "add" && !chosen && !main && emails[0]?.type !== undefined) {
        return;
      }
      const email = addressIn([(main ?? emails[0])?.value], current);
      address.fit = email !== null;
      next.email = email ?? current.email;
      return;
    }
    switch (path) {
      case "active": {
        const flag = flagSchema.safeParse(value);
        if (!flag.success) throw invalid("active takes a boolean");
        next.active = flag.data;
        return;
      }
      case "username":
        next.userName = textValue(value, rawPath);
        if (!next.userName) throw invalid("userName cannot be empty");
        return;
      case "externalid":
        next.externalId = value === null ? null : textValue(value, rawPath);
        return;
      case "displayname":
      case "name.formatted":
        names.display = textValue(value, rawPath);
        return;
      case "name.givenname":
        names.given = textValue(value, rawPath);
        return;
      case "name.familyname":
        names.family = textValue(value, rawPath);
        return;
      case "name": {
        if (!value || typeof value !== "object")
          throw invalid("name takes an object");
        const name = value as Record<string, unknown>;
        if (typeof name.formatted === "string") names.display = name.formatted;
        if (typeof name.givenName === "string") names.given = name.givenName;
        if (typeof name.familyName === "string") names.family = name.familyName;
        return;
      }
      default:
        // Attributes TableurDB does not keep (title, phone numbers, …) are
        // let go, as providers expect.
        return;
    }
  };
  for (const operation of operations) {
    if (operation.path) {
      set(operation.path, operation.value, operation.op);
    } else if (
      operation.op !== "remove" &&
      operation.value &&
      typeof operation.value === "object"
    ) {
      // No path: the value's attributes, each as its own path.
      for (const [key, value] of Object.entries(
        operation.value as Record<string, unknown>,
      )) {
        set(key, value, operation.op);
      }
    } else {
      throw invalid("An operation needs a path or an object value", "noTarget");
    }
  }
  if (!address.fit && next.active) throw invalid("Invalid email");
  const partChanged = names.given !== undefined || names.family !== undefined;
  if (partChanged) {
    const held = heldParts(current);
    next.givenName =
      names.given === undefined ? held.given : namePart(names.given);
    next.familyName =
      names.family === undefined ? held.family : namePart(names.family);
  }
  if (names.display !== undefined || partChanged) {
    const parts = partChanged
      ? [next.givenName, next.familyName].filter(Boolean).join(" ")
      : "";
    next.displayName = scimDisplayName(
      names.display || parts || next.displayName,
      next.email,
    );
  }
  return next;
}

export function scimUserResource(
  user: ScimUserState & {
    id: string;
    created: Date;
    groups?: ReadonlyArray<{ id: string; displayName: string }>;
  },
  baseUrl: string,
) {
  const enterprise = Object.fromEntries(
    SCIM_ENTERPRISE_FIELDS.flatMap((field) => {
      const value = user.enterprise[field];
      return value === null ? [] : [[field, value]];
    }),
  );
  const extended = Object.keys(enterprise).length > 0;
  return {
    schemas: extended ? [SCIM_USER, SCIM_ENTERPRISE] : [SCIM_USER],
    id: user.id,
    ...(user.externalId ? { externalId: user.externalId } : {}),
    userName: user.userName,
    displayName: user.displayName,
    name: {
      formatted: user.displayName,
      ...(user.givenName ? { givenName: user.givenName } : {}),
      ...(user.familyName ? { familyName: user.familyName } : {}),
    },
    emails: [{ value: user.email, type: "work", primary: true }],
    active: user.active,
    ...(extended ? { [SCIM_ENTERPRISE]: enterprise } : {}),
    groups: (user.groups ?? []).map((group) => ({
      value: group.id,
      display: group.displayName,
      $ref: `${baseUrl}/Groups/${group.id}`,
    })),
    meta: {
      resourceType: "User",
      created: user.created.toISOString(),
      lastModified: user.created.toISOString(),
      location: `${baseUrl}/Users/${user.id}`,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Groups                                                              */
/* ------------------------------------------------------------------ */

const memberSchema = z
  .object({ value: z.string().trim().min(1).max(100) })
  .loose();

const groupBodySchema = z
  .object({
    displayName: z.string().trim().min(1).max(200),
    externalId: textSchema.optional().nullable(),
    members: z.array(memberSchema).max(SCIM_MAX_MEMBERS).optional().nullable(),
  })
  .loose();

export type ScimGroupState = {
  displayName: string;
  externalId: string | null;
  members: string[];
};

export function parseScimGroup(body: unknown): ScimGroupState {
  const parsed = groupBodySchema.safeParse(body);
  if (!parsed.success) throw invalid("Invalid group", "invalidSyntax");
  return {
    displayName: parsed.data.displayName,
    externalId: parsed.data.externalId ?? null,
    members: [
      ...new Set((parsed.data.members ?? []).map((member) => member.value)),
    ],
  };
}

/** Member ids an operation's value names: `[{ value }]`, one, or ids. */
function memberIds(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value
    : value === undefined
      ? []
      : [value];
  return list.map((item) => {
    const id =
      typeof item === "string"
        ? item
        : item && typeof item === "object"
          ? (item as { value?: unknown }).value
          : undefined;
    if (typeof id !== "string" || id.trim() === "")
      throw invalid("Invalid member");
    return id.trim();
  });
}

/** What a provider may repeat of a group, and nobody changes. */
const GROUP_IDENTITY = new Set(["id", "schemas", "meta"]);

/** Applies a group PatchOp's operations, in order. */
export function patchScimGroup(
  current: ScimGroupState,
  operations: readonly ScimPatchOperation[],
): ScimGroupState {
  const next = { ...current, members: [...current.members] };
  const members = new Set(next.members);
  const apply = (op: string, rawPath: string | undefined, value: unknown) => {
    const path = bareAttribute(rawPath ?? "", SCIM_GROUP);
    const one = /^members\[\s*value\s+eq\s+"([^"]+)"\s*\]$/i.exec(path);
    if (one) {
      if (op !== "remove")
        throw invalid(`Unsupported path: ${path}`, "invalidPath");
      members.delete(one[1] ?? "");
      return;
    }
    switch (path.toLowerCase()) {
      case "members":
        if (op === "replace") members.clear();
        if (op === "remove") {
          // No value removes every member.
          if (value === undefined) members.clear();
          for (const id of memberIds(value)) members.delete(id);
        } else {
          for (const id of memberIds(value)) members.add(id);
        }
        return;
      case "displayname":
        if (op === "remove")
          throw invalid("displayName cannot be removed", "mutability");
        next.displayName = textValue(value, path);
        if (!next.displayName) throw invalid("displayName cannot be empty");
        return;
      case "externalid":
        next.externalId =
          op === "remove" || value === null ? null : textValue(value, path);
        return;
      case "": {
        if (op === "remove" || !value || typeof value !== "object") {
          throw invalid(
            "An operation needs a path or an object value",
            "noTarget",
          );
        }
        for (const [key, inner] of Object.entries(
          value as Record<string, unknown>,
        )) {
          // What the group is called by, repeated beside what changes.
          if (!GROUP_IDENTITY.has(key.toLowerCase())) apply(op, key, inner);
        }
        return;
      }
      default:
        throw invalid(`Unsupported path: ${path}`, "invalidPath");
    }
  };
  for (const operation of operations) {
    apply(operation.op, operation.path, operation.value);
  }
  if (members.size > SCIM_MAX_MEMBERS) throw invalid("Too many members");
  next.members = [...members];
  return next;
}

export function scimGroupResource(
  group: {
    id: string;
    displayName: string;
    externalId: string | null;
    created: Date;
    updated: Date;
    members?: ReadonlyArray<{ id: string; displayName: string }>;
  },
  baseUrl: string,
) {
  return {
    schemas: [SCIM_GROUP],
    id: group.id,
    ...(group.externalId ? { externalId: group.externalId } : {}),
    displayName: group.displayName,
    ...(group.members
      ? {
          members: group.members.map((member) => ({
            value: member.id,
            display: member.displayName,
            $ref: `${baseUrl}/Users/${member.id}`,
          })),
        }
      : {}),
    meta: {
      resourceType: "Group",
      created: group.created.toISOString(),
      lastModified: group.updated.toISOString(),
      location: `${baseUrl}/Groups/${group.id}`,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Discovery                                                           */
/* ------------------------------------------------------------------ */

export function scimServiceProviderConfig(baseUrl: string) {
  return {
    schemas: [SCIM_CONFIG],
    documentationUri: "https://datatracker.ietf.org/doc/html/rfc7644",
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: SCIM_MAX_PAGE },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      {
        type: "oauthbearertoken",
        name: "Bearer token",
        description: "A provisioning token made in TableurDB's administration",
        primary: true,
      },
    ],
    meta: {
      resourceType: "ServiceProviderConfig",
      location: `${baseUrl}/ServiceProviderConfig`,
    },
  };
}

export function scimResourceTypes(baseUrl: string) {
  return [
    {
      schemas: [SCIM_RESOURCE_TYPE],
      id: "User",
      name: "User",
      endpoint: "/Users",
      schema: SCIM_USER,
      schemaExtensions: [{ schema: SCIM_ENTERPRISE, required: false }],
      meta: {
        resourceType: "ResourceType",
        location: `${baseUrl}/ResourceTypes/User`,
      },
    },
    {
      schemas: [SCIM_RESOURCE_TYPE],
      id: "Group",
      name: "Group",
      endpoint: "/Groups",
      schema: SCIM_GROUP,
      meta: {
        resourceType: "ResourceType",
        location: `${baseUrl}/ResourceTypes/Group`,
      },
    },
  ];
}

const attribute = (
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  name,
  type: "string",
  multiValued: false,
  required: false,
  caseExact: false,
  mutability: "readWrite",
  returned: "default",
  uniqueness: "none",
  ...extra,
});

export function scimSchemas(baseUrl: string) {
  return [
    {
      schemas: [SCIM_SCHEMA],
      id: SCIM_USER,
      name: "User",
      attributes: [
        attribute("userName", { required: true, uniqueness: "server" }),
        attribute("displayName"),
        attribute("name", {
          type: "complex",
          subAttributes: [
            attribute("formatted"),
            attribute("givenName"),
            attribute("familyName"),
          ],
        }),
        attribute("emails", {
          type: "complex",
          multiValued: true,
          subAttributes: [
            attribute("value"),
            attribute("type"),
            attribute("primary", { type: "boolean" }),
          ],
        }),
        attribute("active", { type: "boolean" }),
        attribute("groups", {
          type: "complex",
          multiValued: true,
          mutability: "readOnly",
          subAttributes: [attribute("value"), attribute("display")],
        }),
      ],
      meta: {
        resourceType: "Schema",
        location: `${baseUrl}/Schemas/${SCIM_USER}`,
      },
    },
    {
      schemas: [SCIM_SCHEMA],
      id: SCIM_ENTERPRISE,
      name: "EnterpriseUser",
      attributes: SCIM_ENTERPRISE_FIELDS.map((field) => attribute(field)),
      meta: {
        resourceType: "Schema",
        location: `${baseUrl}/Schemas/${SCIM_ENTERPRISE}`,
      },
    },
    {
      schemas: [SCIM_SCHEMA],
      id: SCIM_GROUP,
      name: "Group",
      attributes: [
        attribute("displayName", { required: true, uniqueness: "server" }),
        attribute("members", {
          type: "complex",
          multiValued: true,
          subAttributes: [attribute("value"), attribute("display")],
        }),
      ],
      meta: {
        resourceType: "Schema",
        location: `${baseUrl}/Schemas/${SCIM_GROUP}`,
      },
    },
  ];
}
