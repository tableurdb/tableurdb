import {
  PRODUCT_NAME,
  intlTag,
  isLocale,
  MAIL_INVITATION_KEYS,
  MAIL_SIGNATURE_KEYS,
  sourceTrouble,
  type InstanceCaller,
  type Locale,
  type Role,
  type AlertKind,
  type InstanceSettings,
} from "@tableurdb/core";
import { hostOf } from "./data/outbound.js";
import type { RoleGift } from "./data/role-notices.js";
import type { NotificationKind } from "./notifications.js";

export type MailLocale = Locale;

/** User preference when present, else the instance default, else English. */
export function resolveLocale(
  userPreference?: MailLocale | null,
  instanceDefault?: InstanceSettings["defaultLocale"] | null,
): MailLocale {
  if (userPreference && isLocale(userPreference)) return userPreference;
  if (instanceDefault && isLocale(instanceDefault)) return instanceDefault;
  return "en";
}

/** The same words in the reader's language. */
export function phrase(
  locale: MailLocale,
  text: Record<MailLocale, string>,
): string {
  return text[locale];
}

/** French puts a non-breaking space before a colon. The others do not. */
export function subjectSeparator(locale: MailLocale): string {
  return locale === "fr" ? "\u00a0: " : ": ";
}

/** How an instant is written: in which language, and in which zone. */
export type Clock = { locale: MailLocale; timeZone: string };

/**
 * How the instance speaks in a mail (ADR 0072): the reader's language, the
 * zone it tells the time in,
 * the name it goes by, the name its mail is sent under, what closes each
 * mail, and its own note in an invitation. Every mail is written and sent
 * with one, so that none leaves under another name than the others.
 */
export type MailVoice = Clock & {
  /** The instance's name, or the product's until it has one. */
  name: string;
  /** Before the sender's address; null leaves the address alone. */
  sender: string | null;
  signature: string | null;
  invitationNote: string | null;
};

/** A number as the reader's language writes it: 1,500 in English, 1 500 in French. */
function numberIn(locale: MailLocale, value: number): string {
  return new Intl.NumberFormat(intlTag(locale)).format(value);
}

/** Whether the reader's language says so many as it says one: zero too, in French. */
function oneIn(locale: MailLocale, value: number): boolean {
  return new Intl.PluralRules(intlTag(locale)).select(value) === "one";
}

/** The voice for a reader: their language when known, else the instance's. */
export function mailVoice(
  settings: Pick<
    InstanceSettings,
    | "defaultLocale"
    | "defaultTimeZone"
    | "instanceName"
    | "mailSenderName"
    | (typeof MAIL_SIGNATURE_KEYS)[Locale]
    | (typeof MAIL_INVITATION_KEYS)[Locale]
  >,
  preference?: MailLocale | null,
): MailVoice {
  const locale = resolveLocale(preference, settings.defaultLocale);
  return {
    locale,
    timeZone: settings.defaultTimeZone,
    name: settings.instanceName ?? PRODUCT_NAME,
    sender: settings.mailSenderName ?? settings.instanceName,
    signature: settings[MAIL_SIGNATURE_KEYS[locale]],
    invitationNote: settings[MAIL_INVITATION_KEYS[locale]],
  };
}

function tableQuoted(locale: MailLocale, tableName: string): string {
  return phrase(locale, {
    en: `"${tableName}"`,
    fr: `«\u00a0${tableName}\u00a0»`,
    de: `„${tableName}“`,
    es: `«${tableName}»`,
    pt: `«${tableName}»`,
  });
}

/** The notices that write their own mail, subject and text (`notice.mail`). */
type OwnMailKind = "role_ending" | "access_review";

/** The notices whose subject is written here: every other one. */
export type SubjectKind = Exclude<NotificationKind, OwnMailKind>;

/** Those one line says; rows assigned are counted (`rowsAssigned`). */
type OneLineKind = Exclude<SubjectKind, "assigned">;

/**
 * What a subject says beside its table or base: the name of its automation or
 * its webhook, and why the webhook was turned off.
 */
type SubjectNames = {
  instance: string;
  name: string;
  reason: string | undefined;
};

const NOTIFICATION_SUBJECTS: Record<
  MailLocale,
  Record<OneLineKind, (tableName: string, names: SubjectNames) => string>
> = {
  en: {
    mention: (table) => `You were mentioned in ${tableQuoted("en", table)}`,
    reply: (table) => `New reply in ${tableQuoted("en", table)}`,
    automation: (table, { name }) =>
      `Automation ${tableQuoted("en", name)} in ${tableQuoted("en", table)}`,
    automation_failed: (table, { name }) =>
      `Automation ${tableQuoted("en", name)} failed in ${tableQuoted("en", table)}`,
    webhook_disabled: (table, { name, reason }) =>
      reason === "gone"
        ? `Webhook ${tableQuoted("en", name)} on ${tableQuoted("en", table)} was turned off: its address says it is gone`
        : `Webhook ${tableQuoted("en", name)} on ${tableQuoted("en", table)} was turned off after repeated failures`,
    webhook_failing: (table, { name }) =>
      `Webhook ${tableQuoted("en", name)} on ${tableQuoted("en", table)} is not getting through`,
    author_gone: (base) =>
      `Automations or webhooks of ${tableQuoted("en", base)} have stopped: their author no longer has the rights they need`,
    restore_point_failed: (base) =>
      `${tableQuoted("en", base)} could not make its restore point`,
    row_changed: (table, { instance }) =>
      `A sealed row in ${tableQuoted("en", table)} changed outside ${instance}`,
    proposal: (table) => `A change is proposed in ${tableQuoted("en", table)}`,
    role_given: (table) => `A role changed on ${tableQuoted("en", table)}`,
    owner_named: (table) => `A new owner on ${tableQuoted("en", table)}`,
    account_locked: () => `An account was locked`,
    admin_access: (table) =>
      `An administrator opened ${tableQuoted("en", table)}`,
    acting_as: () => `An administrator is acting as you`,
    acting_as_bases: () =>
      `An administrator is acting as someone on your bases`,
  },
  de: {
    mention: (table) => `Sie wurden in ${tableQuoted("de", table)} erwähnt`,
    reply: (table) => `Neue Antwort in ${tableQuoted("de", table)}`,
    automation: (table, { name }) =>
      `Automatisierung ${tableQuoted("de", name)} in ${tableQuoted("de", table)}`,
    automation_failed: (table, { name }) =>
      `Automatisierung ${tableQuoted("de", name)} in ${tableQuoted("de", table)} fehlgeschlagen`,
    webhook_disabled: (table, { name, reason }) =>
      reason === "gone"
        ? `Webhook ${tableQuoted("de", name)} in ${tableQuoted("de", table)} wurde abgeschaltet: Die Adresse meldet, dass es sie nicht mehr gibt`
        : `Webhook ${tableQuoted("de", name)} in ${tableQuoted("de", table)} wurde nach wiederholten Fehlschlägen abgeschaltet`,
    webhook_failing: (table, { name }) =>
      `Webhook ${tableQuoted("de", name)} in ${tableQuoted("de", table)} kommt nicht durch`,
    author_gone: (base) =>
      `Automatisierungen oder Webhooks in ${tableQuoted("de", base)} laufen nicht mehr: Wer sie erstellt hat, hat die nötigen Rechte nicht mehr`,
    restore_point_failed: (base) =>
      `${tableQuoted("de", base)} konnte ihren Wiederherstellungspunkt nicht erstellen`,
    row_changed: (table, { instance }) =>
      `Eine versiegelte Zeile in ${tableQuoted("de", table)} hat sich außerhalb von ${instance} geändert`,
    proposal: (table) =>
      `Ein Änderungsvorschlag in ${tableQuoted("de", table)}`,
    role_given: (table) =>
      `Eine Rolle in ${tableQuoted("de", table)} hat sich geändert`,
    owner_named: (table) =>
      `Ein neuer Eigentümer in ${tableQuoted("de", table)}`,
    account_locked: () => `Ein Konto wurde gesperrt`,
    admin_access: (table) =>
      `Ein Administrator hat ${tableQuoted("de", table)} geöffnet`,
    acting_as: () => `Ein Administrator handelt in Ihrem Namen`,
    acting_as_bases: () =>
      `Ein Administrator handelt im Namen einer Person in Ihren Basen`,
  },
  es: {
    mention: (table) => `Le han mencionado en ${tableQuoted("es", table)}`,
    reply: (table) => `Nueva respuesta en ${tableQuoted("es", table)}`,
    automation: (table, { name }) =>
      `Automatización ${tableQuoted("es", name)} en ${tableQuoted("es", table)}`,
    automation_failed: (table, { name }) =>
      `La automatización ${tableQuoted("es", name)} ha fallado en ${tableQuoted("es", table)}`,
    webhook_disabled: (table, { name, reason }) =>
      reason === "gone"
        ? `El webhook ${tableQuoted("es", name)} de ${tableQuoted("es", table)} se ha desactivado: su dirección indica que ya no existe`
        : `El webhook ${tableQuoted("es", name)} de ${tableQuoted("es", table)} se ha desactivado tras varios fallos seguidos`,
    webhook_failing: (table, { name }) =>
      `El webhook ${tableQuoted("es", name)} de ${tableQuoted("es", table)} no llega a su destino`,
    author_gone: (base) =>
      `Hay automatizaciones o webhooks detenidos en ${tableQuoted("es", base)}: quien los creó ya no tiene los permisos necesarios`,
    restore_point_failed: (base) =>
      `No se ha podido crear el punto de restauración de ${tableQuoted("es", base)}`,
    row_changed: (table, { instance }) =>
      `Una fila sellada de ${tableQuoted("es", table)} ha cambiado fuera de ${instance}`,
    proposal: (table) => `Un cambio propuesto en ${tableQuoted("es", table)}`,
    role_given: (table) => `Un rol ha cambiado en ${tableQuoted("es", table)}`,
    owner_named: (table) => `Nuevo propietario en ${tableQuoted("es", table)}`,
    account_locked: () => `Se ha bloqueado una cuenta`,
    admin_access: (table) =>
      `Un administrador ha abierto ${tableQuoted("es", table)}`,
    acting_as: () => `Un administrador actúa como usted`,
    acting_as_bases: () =>
      `Un administrador actúa como otra persona en sus bases`,
  },
  pt: {
    mention: (table) => `Foi mencionado em ${tableQuoted("pt", table)}`,
    reply: (table) => `Nova resposta em ${tableQuoted("pt", table)}`,
    automation: (table, { name }) =>
      `Automatização ${tableQuoted("pt", name)} em ${tableQuoted("pt", table)}`,
    automation_failed: (table, { name }) =>
      `A automatização ${tableQuoted("pt", name)} falhou em ${tableQuoted("pt", table)}`,
    webhook_disabled: (table, { name, reason }) =>
      reason === "gone"
        ? `O webhook ${tableQuoted("pt", name)} em ${tableQuoted("pt", table)} foi desativado: o seu endereço indica que já não existe`
        : `O webhook ${tableQuoted("pt", name)} em ${tableQuoted("pt", table)} foi desativado após falhas repetidas`,
    webhook_failing: (table, { name }) =>
      `O webhook ${tableQuoted("pt", name)} em ${tableQuoted("pt", table)} não chega ao destino`,
    author_gone: (base) =>
      `Há automatizações ou webhooks parados em ${tableQuoted("pt", base)}: quem os criou já não tem as permissões necessárias`,
    restore_point_failed: (base) =>
      `Não foi possível criar o ponto de restauro de ${tableQuoted("pt", base)}`,
    row_changed: (table, { instance }) =>
      `Uma linha selada de ${tableQuoted("pt", table)} mudou fora de ${instance}`,
    proposal: (table) =>
      `Uma alteração proposta em ${tableQuoted("pt", table)}`,
    role_given: (table) => `Um papel mudou em ${tableQuoted("pt", table)}`,
    owner_named: (table) => `Novo proprietário em ${tableQuoted("pt", table)}`,
    account_locked: () => `Uma conta foi bloqueada`,
    admin_access: (table) =>
      `Um administrador abriu ${tableQuoted("pt", table)}`,
    acting_as: () => `Um administrador está a agir como si`,
    acting_as_bases: () =>
      `Um administrador está a agir como outra pessoa nas suas bases`,
  },
  fr: {
    mention: (table) =>
      `Vous avez été mentionné dans ${tableQuoted("fr", table)}`,
    reply: (table) => `Nouvelle réponse dans ${tableQuoted("fr", table)}`,
    automation: (table, { name }) =>
      `Automatisation ${tableQuoted("fr", name)} dans ${tableQuoted("fr", table)}`,
    automation_failed: (table, { name }) =>
      `L’automatisation ${tableQuoted("fr", name)} a échoué dans ${tableQuoted("fr", table)}`,
    webhook_disabled: (table, { name, reason }) =>
      reason === "gone"
        ? `Le webhook ${tableQuoted("fr", name)} de ${tableQuoted("fr", table)} a été désactivé\u00a0: son adresse dit ne plus exister`
        : `Le webhook ${tableQuoted("fr", name)} de ${tableQuoted("fr", table)} a été désactivé après des échecs répétés`,
    webhook_failing: (table, { name }) =>
      `Le webhook ${tableQuoted("fr", name)} de ${tableQuoted("fr", table)} n’aboutit pas`,
    author_gone: (base) =>
      `Des automatisations ou des webhooks de ${tableQuoted("fr", base)} se sont arrêtés\u00a0: leur auteur n’a plus les droits nécessaires`,
    restore_point_failed: (base) =>
      `${tableQuoted("fr", base)} n’a pas pu créer son point de restauration`,
    row_changed: (table, { instance }) =>
      `Une ligne scellée de ${tableQuoted("fr", table)} a changé sans passer par ${instance}`,
    proposal: (table) =>
      `Une modification proposée dans ${tableQuoted("fr", table)}`,
    role_given: (table) => `Un rôle a changé sur ${tableQuoted("fr", table)}`,
    owner_named: (table) =>
      `Nouveau propriétaire sur ${tableQuoted("fr", table)}`,
    account_locked: () => `Un compte a été verrouillé`,
    admin_access: (table) =>
      `Un administrateur a ouvert ${tableQuoted("fr", table)}`,
    acting_as: () => `Un administrateur agit à votre place`,
    acting_as_bases: () =>
      `Un administrateur agit à la place de quelqu’un sur vos bases`,
  },
};

const NOTIFICATION_FOOTER: Record<MailLocale, string> = {
  en: "You receive this email because of your notification preferences.",
  fr: "Vous recevez cet email selon vos préférences de notification.",
  de: "Sie erhalten diese E-Mail aufgrund Ihrer Benachrichtigungseinstellungen.",
  es: "Recibe este correo por sus preferencias de notificación.",
  pt: "Recebe este e-mail devido às suas preferências de notificação.",
};

/** Whether a notice of this name has its subject written here. */
export function hasSubject(kind: string): kind is SubjectKind {
  return kind === "assigned" || hasOneLine(kind);
}

function hasOneLine(kind: string): kind is OneLineKind {
  return Object.hasOwn(NOTIFICATION_SUBJECTS.en, kind);
}

/**
 * What a proposer is told once theirs is answered. The notice of a proposal
 * made and of one answered are one kind, told apart by their state: said in
 * the words of a proposal made, an answer read as someone else's change to
 * answer.
 */
const PROPOSAL_ANSWERED: Record<
  MailLocale,
  Record<"accepted" | "declined", (tableName: string) => string>
> = {
  en: {
    accepted: (table) =>
      `The change you proposed in ${tableQuoted("en", table)} was accepted`,
    declined: (table) =>
      `The change you proposed in ${tableQuoted("en", table)} was declined`,
  },
  fr: {
    accepted: (table) =>
      `La modification que vous avez proposée dans ${tableQuoted("fr", table)} a été acceptée`,
    declined: (table) =>
      `La modification que vous avez proposée dans ${tableQuoted("fr", table)} a été refusée`,
  },
  de: {
    accepted: (table) =>
      `Die Änderung, die Sie in ${tableQuoted("de", table)} vorgeschlagen haben, wurde angenommen`,
    declined: (table) =>
      `Die Änderung, die Sie in ${tableQuoted("de", table)} vorgeschlagen haben, wurde abgelehnt`,
  },
  es: {
    accepted: (table) =>
      `El cambio que usted propuso en ${tableQuoted("es", table)} ha sido aceptado`,
    declined: (table) =>
      `El cambio que usted propuso en ${tableQuoted("es", table)} ha sido rechazado`,
  },
  pt: {
    accepted: (table) =>
      `A alteração que propôs em ${tableQuoted("pt", table)} foi aceite`,
    declined: (table) =>
      `A alteração que propôs em ${tableQuoted("pt", table)} foi recusada`,
  },
};

/** What someone did that is told by their name: `who` did it, to the reader. */
const DONE_BY: Record<
  | "mention"
  | "reply"
  | "joined"
  | "followed"
  | "proposal"
  | "accepted"
  | "declined",
  (locale: MailLocale, who: string, table: string) => string
> = {
  mention: (locale, who, table) =>
    phrase(locale, {
      en: `${who} mentioned you in ${table}`,
      fr: `${who} vous a mentionné dans ${table}`,
      de: `${who} hat Sie in ${table} erwähnt`,
      es: `${who} le ha mencionado en ${table}`,
      pt: `${who} mencionou o seu nome em ${table}`,
    }),
  reply: (locale, who, table) =>
    phrase(locale, {
      en: `${who} replied to your comment in ${table}`,
      fr: `${who} a répondu à votre commentaire dans ${table}`,
      de: `${who} hat auf Ihren Kommentar in ${table} geantwortet`,
      es: `${who} ha respondido a su comentario en ${table}`,
      pt: `${who} respondeu ao seu comentário em ${table}`,
    }),
  joined: (locale, who, table) =>
    phrase(locale, {
      en: `${who} replied in a thread you take part in, in ${table}`,
      fr: `${who} a répondu dans un fil auquel vous participez, dans ${table}`,
      de: `${who} hat in einem Thread geantwortet, an dem Sie teilnehmen, in ${table}`,
      es: `${who} ha respondido en un hilo en el que participa, en ${table}`,
      pt: `${who} respondeu numa conversa em que participa, em ${table}`,
    }),
  followed: (locale, who, table) =>
    phrase(locale, {
      en: `${who} commented on a row you follow in ${table}`,
      fr: `${who} a commenté une ligne que vous suivez dans ${table}`,
      de: `${who} hat eine Zeile kommentiert, der Sie in ${table} folgen`,
      es: `${who} ha comentado una fila que usted sigue en ${table}`,
      pt: `${who} comentou uma linha que segue em ${table}`,
    }),
  proposal: (locale, who, table) =>
    phrase(locale, {
      en: `${who} proposed a change to a row in ${table}`,
      fr: `${who} a proposé une modification d’une ligne dans ${table}`,
      de: `${who} hat eine Änderung an einer Zeile in ${table} vorgeschlagen`,
      es: `${who} ha propuesto un cambio en una fila de ${table}`,
      pt: `${who} propôs uma alteração a uma linha em ${table}`,
    }),
  accepted: (locale, who, table) =>
    phrase(locale, {
      en: `${who} accepted the change you proposed in ${table}`,
      fr: `${who} a accepté la modification que vous avez proposée dans ${table}`,
      de: `${who} hat die Änderung angenommen, die Sie in ${table} vorgeschlagen haben`,
      es: `${who} ha aceptado el cambio que usted propuso en ${table}`,
      pt: `${who} aceitou a alteração que propôs em ${table}`,
    }),
  declined: (locale, who, table) =>
    phrase(locale, {
      en: `${who} declined the change you proposed in ${table}`,
      fr: `${who} a refusé la modification que vous avez proposée dans ${table}`,
      de: `${who} hat die Änderung abgelehnt, die Sie in ${table} vorgeschlagen haben`,
      es: `${who} ha rechazado el cambio que usted propuso en ${table}`,
      pt: `${who} recusou a alteração que propôs em ${table}`,
    }),
};

/** The rows given to someone: one, or as many as one gesture gave them. */
function rowsAssigned(
  locale: MailLocale,
  { actor, count }: NoticeData,
  table: string,
): string {
  const rows = Number(count ?? 1);
  const many = numberIn(locale, rows);
  if (actor !== undefined) {
    return rows === 1
      ? phrase(locale, {
          en: `${actor} assigned you a row in ${table}`,
          fr: `${actor} vous a assigné une ligne dans ${table}`,
          de: `${actor} hat Ihnen eine Zeile in ${table} zugewiesen`,
          es: `${actor} le ha asignado una fila en ${table}`,
          pt: `${actor} atribuiu-lhe uma linha em ${table}`,
        })
      : phrase(locale, {
          en: `${actor} assigned you ${many} rows in ${table}`,
          fr: `${actor} vous a assigné ${many} lignes dans ${table}`,
          de: `${actor} hat Ihnen ${many} Zeilen in ${table} zugewiesen`,
          es: `${actor} le ha asignado ${many} filas en ${table}`,
          pt: `${actor} atribuiu-lhe ${many} linhas em ${table}`,
        });
  }
  return rows === 1
    ? phrase(locale, {
        en: `A row was assigned to you in ${table}`,
        fr: `Une ligne vous a été assignée dans ${table}`,
        de: `Ihnen wurde eine Zeile in ${table} zugewiesen`,
        es: `Se le ha asignado una fila en ${table}`,
        pt: `Foi-lhe atribuída uma linha em ${table}`,
      })
    : phrase(locale, {
        en: `${many} rows were assigned to you in ${table}`,
        fr: `${many} lignes vous ont été assignées dans ${table}`,
        de: `Ihnen wurden ${many} Zeilen in ${table} zugewiesen`,
        es: `Se le han asignado ${many} filas en ${table}`,
        pt: `Foram-lhe atribuídas ${many} linhas em ${table}`,
      });
}

/**
 * What a notice says in a mail, from what it holds (`notifications.data`):
 * its `table` or its `base`; who did it, their `actor`, when it is someone
 * who still has an account; of a comment, the `thread` when its reader did not
 * begin it, or follows its row; of rows assigned, their `count` past one; of an
 * automation, its `name` and the `message` it sends; of a webhook, its `name`
 * and the `reason` it was turned off for; of a proposal, its `state`: accepted or declined for its proposer, anything else for one just
 * made.
 */
export type NoticeData = Readonly<Record<string, string | undefined>>;

function isDoneBy(done: string): done is keyof typeof DONE_BY {
  return Object.hasOwn(DONE_BY, done);
}

/** An automation that waits for a step its table's circuit no longer has. */
const STEP_GONE: Record<MailLocale, (name: string, table: string) => string> = {
  en: (name, table) =>
    `Automation ${name} no longer starts: its step was taken out of the circuit of ${table}`,
  fr: (name, table) =>
    `L’automatisation ${name} ne démarre plus\u00a0: son étape a été retirée du circuit de ${table}`,
  de: (name, table) =>
    `Automatisierung ${name} startet nicht mehr: Ihr Schritt wurde aus dem Ablauf von ${table} entfernt`,
  es: (name, table) =>
    `La automatización ${name} ya no se inicia: su paso se ha quitado del circuito de ${table}`,
  pt: (name, table) =>
    `A automatização ${name} já não se inicia: o seu passo foi retirado do circuito de ${table}`,
};

/** A notice's subject; of one that writes its own mail, the table's name. */
export function notificationSubject(
  voice: MailVoice,
  kind: NotificationKind,
  data: NoticeData,
): string {
  const { actor, state } = data;
  const { locale } = voice;
  const tableName = data.table ?? data.base ?? "—";
  if (kind === "assigned") {
    return rowsAssigned(locale, data, tableQuoted(locale, tableName));
  }
  const answered =
    kind === "proposal" && (state === "accepted" || state === "declined")
      ? state
      : null;
  // A thread the reader takes part in and did not begin, or a row they follow.
  const thread =
    kind === "reply" && (data.thread === "joined" || data.thread === "followed")
      ? data.thread
      : null;
  const done = answered ?? thread ?? kind;
  if (actor !== undefined && isDoneBy(done)) {
    return DONE_BY[done](locale, actor, tableQuoted(locale, tableName));
  }
  if (answered) return PROPOSAL_ANSWERED[locale][answered](tableName);
  const name = data.name ?? "—";
  if (kind === "automation_failed" && data.code === "step_gone") {
    return STEP_GONE[locale](
      tableQuoted(locale, name),
      tableQuoted(locale, tableName),
    );
  }
  // A webhook may bear its address for a name, as did those without one in
  // what waits since an earlier version: a mail carries none of its path.
  const host = kind.startsWith("webhook_") ? hostOf(name) : null;
  return hasOneLine(kind)
    ? NOTIFICATION_SUBJECTS[locale][kind](tableName, {
        instance: voice.name,
        name: host ?? name,
        reason: data.reason,
      })
    : tableName;
}

export function notificationMailSubject(
  voice: MailVoice,
  kind: NotificationKind,
  data: NoticeData,
): string {
  return `${voice.name}${subjectSeparator(voice.locale)}${notificationSubject(voice, kind, data)}`;
}

/**
 * What an automation tells someone, as the bell writes it: its name, then
 * its message. Nothing for another notice, nor for a message left empty by
 * the row's values.
 */
export function automationMessage(
  voice: MailVoice,
  kind: string,
  data: NoticeData,
): string | undefined {
  return kind === "automation" && data.message
    ? `${data.name ?? "—"}${subjectSeparator(voice.locale)}${data.message}`
    : undefined;
}

/** The line that stops immediate mail for one kind of notice. */
export function unsubscribeLine(locale: MailLocale, url: string): string {
  return phrase(locale, {
    en: `Stop immediate email for this kind of notice: ${url}`,
    fr: `Pour ne plus recevoir ce type de message par email immédiat\u00a0: ${url}`,
    de: `Keine sofortigen E-Mails mehr für diese Art von Hinweis: ${url}`,
    es: `No recibir más correos inmediatos para este tipo de aviso: ${url}`,
    pt: `Deixar de receber e-mails imediatos para este tipo de aviso: ${url}`,
  });
}

export function notificationMailBody(
  voice: MailVoice,
  kind: NotificationKind,
  data: NoticeData,
  link: string,
  unsubscribe?: string,
): string {
  const said =
    automationMessage(voice, kind, data) ??
    `${notificationSubject(voice, kind, data)}.`;
  const footer = unsubscribe
    ? `${NOTIFICATION_FOOTER[voice.locale]}\n${unsubscribeLine(voice.locale, unsubscribe)}`
    : NOTIFICATION_FOOTER[voice.locale];
  return `${said}\n\n${link}\n\n${footer}`;
}

export function invitationMailSubject(
  voice: MailVoice,
  baseName: string,
): string {
  const quoted = tableQuoted(voice.locale, baseName);
  const subject = phrase(voice.locale, {
    en: `invitation to ${quoted}`,
    fr: `invitation à ${quoted}`,
    de: `Einladung zu ${quoted}`,
    es: `invitación a ${quoted}`,
    pt: `convite para ${quoted}`,
  });
  return `${voice.name}${subjectSeparator(voice.locale)}${subject}`;
}

/**
 * Whether a name holds an address a mail reader would make a link of: anyone
 * may choose theirs, and an invitation goes to people who know neither them
 * nor this instance.
 */
export function holdsAddress(name: string): boolean {
  return /:\/\/|\bwww\.|[\p{L}\p{N}]\.\p{L}{2,}/iu.test(name);
}

export function invitationMailBody(
  voice: MailVoice,
  input: {
    inviterName: string;
    link: string;
    expiresAt: Date;
  },
): string {
  // The instance's own note sits between who invites and the link: the
  // link and its expiry are there whatever the note says.
  const note = voice.invitationNote ? `${voice.invitationNote}\n\n` : "";
  const expires = moment(voice, input.expiresAt);
  if (holdsAddress(input.inviterName)) {
    return phrase(voice.locale, {
      en: `You are invited to ${voice.name}.\n\n${note}${input.link}\n\nThe link expires on ${expires}.`,
      fr: `Une invitation vous attend sur ${voice.name}.\n\n${note}${input.link}\n\nLe lien expire le ${expires}.`,
      de: `Sie sind zu ${voice.name} eingeladen.\n\n${note}${input.link}\n\nDer Link läuft am ${expires} ab.`,
      es: `Ha recibido una invitación a ${voice.name}.\n\n${note}${input.link}\n\nEl enlace caduca el ${expires}.`,
      pt: `Recebeu um convite para ${voice.name}.\n\n${note}${input.link}\n\nO link expira em ${expires}.`,
    });
  }
  return phrase(voice.locale, {
    en: `${input.inviterName} invited you to ${voice.name}.\n\n${note}${input.link}\n\nThe link expires on ${expires}.`,
    fr: `${input.inviterName} vous invite sur ${voice.name}.\n\n${note}${input.link}\n\nLe lien expire le ${expires}.`,
    de: `${input.inviterName} lädt Sie zu ${voice.name} ein.\n\n${note}${input.link}\n\nDer Link läuft am ${expires} ab.`,
    es: `${input.inviterName} le invita a ${voice.name}.\n\n${note}${input.link}\n\nEl enlace caduca el ${expires}.`,
    pt: `${input.inviterName} convida-o para ${voice.name}.\n\n${note}${input.link}\n\nO link expira em ${expires}.`,
  });
}

/**
 * What a base's owners are told when an administrator lets themselves in
 * (ADR 0074): for an hour, reading only, or with a role they gave
 * themselves. Always who, and the reason they gave. Or that they put the
 * base in the trash, which its owners would find out by its absence.
 */
export type AdminAccessNotice = {
  adminName: string;
  baseName: string;
} & (
  | { mode: "emergency"; reason: string; until: Date }
  /** One of the four by its key, or a made role by its name (ADR 0128). */
  | { mode: "role"; reason: string; role: string }
  /** Until when it can be taken back. */
  | { mode: "trashed"; until: Date }
);

function roleName(locale: MailLocale, role: string): string {
  return (
    (ROLE_NAMES[locale] as Record<string, string | undefined>)[role] ?? role
  );
}

const ROLE_NAMES: Record<MailLocale, Record<Role, string>> = {
  en: {
    owner: "owner",
    editor: "editor",
    commenter: "commenter",
    viewer: "viewer",
    contributor: "contributor",
    validator: "validator",
    reader: "reader",
  },
  de: {
    owner: "Eigentümer",
    editor: "Bearbeiter",
    commenter: "Kommentator",
    viewer: "Betrachter",
    contributor: "Mitwirkender",
    validator: "Prüfer",
    reader: "Leser",
  },
  es: {
    owner: "propietario",
    editor: "editor",
    commenter: "comentarista",
    viewer: "observador",
    contributor: "contribuidor",
    validator: "validador",
    reader: "lector",
  },
  pt: {
    owner: "proprietário",
    editor: "editor",
    commenter: "comentador",
    viewer: "observador",
    contributor: "contribuidor",
    validator: "validador",
    reader: "leitor",
  },
  fr: {
    owner: "propriétaire",
    editor: "éditeur",
    commenter: "commentateur",
    viewer: "lecteur",
    contributor: "contributeur",
    validator: "valideur",
    reader: "consultant",
  },
};

export function adminAccessMailSubject(
  voice: MailVoice,
  notice: AdminAccessNotice,
): string {
  const quoted = tableQuoted(voice.locale, notice.baseName);
  const subject =
    notice.mode === "trashed"
      ? phrase(voice.locale, {
          en: `an administrator put ${quoted} in the trash`,
          fr: `un administrateur a mis ${quoted} à la corbeille`,
          de: `ein Administrator hat ${quoted} in den Papierkorb verschoben`,
          es: `un administrador ha movido ${quoted} a la papelera`,
          pt: `um administrador colocou ${quoted} no lixo`,
        })
      : notice.mode === "emergency"
        ? phrase(voice.locale, {
            en: `an administrator opened ${quoted}`,
            fr: `un administrateur a ouvert ${quoted}`,
            de: `ein Administrator hat ${quoted} geöffnet`,
            es: `un administrador ha abierto ${quoted}`,
            pt: `um administrador abriu ${quoted}`,
          })
        : phrase(voice.locale, {
            en: `an administrator gave themselves a role on ${quoted}`,
            fr: `un administrateur s’est donné un rôle sur ${quoted}`,
            de: `ein Administrator hat sich eine Rolle in ${quoted} gegeben`,
            es: `un administrador se ha dado un rol en ${quoted}`,
            pt: `um administrador atribuiu a si próprio um papel em ${quoted}`,
          });
  return `${voice.name}${subjectSeparator(voice.locale)}${subject}`;
}

export function adminAccessMailBody(
  voice: MailVoice,
  notice: AdminAccessNotice,
  link: string,
): string {
  const quoted = tableQuoted(voice.locale, notice.baseName);
  if (notice.mode === "trashed") {
    const until = moment(voice, notice.until);
    return phrase(voice.locale, {
      en: `${notice.adminName}, an administrator of ${voice.name}, put your base ${quoted} in the trash. Nobody can open it there. You can restore it until ${until}; it is then deleted for good, with its rows and files.\n\nIt is under “Deleted bases”, on your home page:\n${link}`,
      fr: `${notice.adminName}, qui administre ${voice.name}, a mis votre base ${quoted} à la corbeille. Personne ne peut plus l’ouvrir. Vous pouvez la restaurer jusqu’au ${until}\u00a0; elle est ensuite supprimée définitivement, avec ses lignes et ses fichiers.\n\nElle est sous «\u00a0Bases supprimées\u00a0», sur votre page d’accueil\u00a0:\n${link}`,
      de: `${notice.adminName}, Administrator von ${voice.name}, hat Ihre Basis ${quoted} in den Papierkorb verschoben. Dort kann sie niemand öffnen. Sie können sie bis zum ${until} wiederherstellen; danach wird sie mit ihren Zeilen und Dateien endgültig gelöscht.\n\nSie finden sie auf Ihrer Startseite unter „Gelöschte Basen“:\n${link}`,
      es: `${notice.adminName}, administrador de ${voice.name}, ha movido su base ${quoted} a la papelera. Allí nadie puede abrirla. Puede restaurarla hasta el ${until}; después se elimina definitivamente, con sus filas y sus archivos.\n\nEstá en «Bases eliminadas», en su página de inicio:\n${link}`,
      pt: `${notice.adminName}, administrador de ${voice.name}, colocou a sua base ${quoted} no lixo. Lá ninguém a pode abrir. Pode restaurá-la até ${until}; depois é eliminada definitivamente, com as suas linhas e os seus ficheiros.\n\nEstá em “Bases eliminadas”, na sua página inicial:\n${link}`,
    });
  }
  const when = notice.mode === "emergency" ? moment(voice, notice.until) : "";
  const role =
    notice.mode === "role" ? roleName(voice.locale, notice.role) : "";
  const what = phrase(voice.locale, {
    en:
      notice.mode === "emergency"
        ? `${notice.adminName}, an administrator of ${voice.name}, opened your base ${quoted} without being a member of it. They can read it, and change nothing, until ${when}.`
        : `${notice.adminName}, an administrator of ${voice.name}, gave themselves the role of ${role} on your base ${quoted}. You can change this role or take it away, as for any member.`,
    fr:
      notice.mode === "emergency"
        ? `${notice.adminName}, qui administre ${voice.name}, a ouvert votre base ${quoted} sans en être membre. Cette personne peut la lire, sans rien y modifier, jusqu’au ${when}.`
        : `${notice.adminName}, qui administre ${voice.name}, s’est donné le rôle ${role} sur votre base ${quoted}. Vous pouvez changer ce rôle ou le retirer, comme pour tout membre.`,
    de:
      notice.mode === "emergency"
        ? `${notice.adminName}, Administrator von ${voice.name}, hat Ihre Basis ${quoted} geöffnet, ohne Mitglied zu sein. Diese Person kann sie bis zum ${when} lesen, aber nichts daran ändern.`
        : `${notice.adminName}, Administrator von ${voice.name}, hat sich in Ihrer Basis ${quoted} die Rolle ${role} gegeben. Sie können diese Rolle ändern oder entziehen, wie bei jedem Mitglied.`,
    es:
      notice.mode === "emergency"
        ? `${notice.adminName}, administrador de ${voice.name}, ha abierto su base ${quoted} sin ser miembro. Puede leerla, sin cambiar nada, hasta el ${when}.`
        : `${notice.adminName}, administrador de ${voice.name}, se ha dado el rol de ${role} en su base ${quoted}. Puede cambiar este rol o retirarlo, como con cualquier miembro.`,
    pt:
      notice.mode === "emergency"
        ? `${notice.adminName}, administrador de ${voice.name}, abriu a sua base ${quoted} sem ser membro. Pode lê-la, sem alterar nada, até ${when}.`
        : `${notice.adminName}, administrador de ${voice.name}, atribuiu a si próprio o papel de ${role} na sua base ${quoted}. Pode alterar este papel ou retirá-lo, como a qualquer membro.`,
  });
  const close = phrase(voice.locale, {
    en: `The reason they gave:\n${notice.reason}\n\nIt is written to the instance's change trail. The members of the base:\n${link}`,
    fr: `La raison donnée\u00a0:\n${notice.reason}\n\nC’est inscrit au journal des modifications de l’instance. Les membres de la base\u00a0:\n${link}`,
    de: `Der angegebene Grund:\n${notice.reason}\n\nDies ist im Änderungsprotokoll der Instanz festgehalten. Die Mitglieder der Basis:\n${link}`,
    es: `El motivo indicado:\n${notice.reason}\n\nQueda anotado en el registro de cambios de la instancia. Los miembros de la base:\n${link}`,
    pt: `O motivo indicado:\n${notice.reason}\n\nFica anotado no registo de alterações da instância. Os membros da base:\n${link}`,
  });
  return `${what}\n\n${close}`;
}

export function actingAsMailSubject(voice: MailVoice): string {
  return `${voice.name}${subjectSeparator(voice.locale)}${phrase(voice.locale, {
    en: "an administrator is acting as you",
    fr: "un administrateur agit en tant que vous",
    de: "ein Administrator handelt in Ihrem Namen",
    es: "un administrador actúa como usted",
    pt: "um administrador está a agir como si",
  })}`;
}

export function actingAsMailBody(
  voice: MailVoice,
  notice: { adminName: string; reason: string; until: Date },
): string {
  const when = moment(voice, notice.until);
  return phrase(voice.locale, {
    en: `${notice.adminName}, an administrator of ${voice.name}, is acting as you until ${when}. Changes will carry their name.\n\nThe reason they gave:\n${notice.reason}`,
    fr: `${notice.adminName}, qui administre ${voice.name}, agit en tant que vous jusqu’au ${when}. Les modifications porteront son nom.\n\nLa raison donnée\u00a0:\n${notice.reason}`,
    de: `${notice.adminName}, Administrator von ${voice.name}, handelt bis zum ${when} in Ihrem Namen. Änderungen tragen den Namen dieser Person.\n\nDer angegebene Grund:\n${notice.reason}`,
    es: `${notice.adminName}, administrador de ${voice.name}, actúa como usted hasta el ${when}. Los cambios llevarán el nombre de esa persona.\n\nEl motivo indicado:\n${notice.reason}`,
    pt: `${notice.adminName}, administrador de ${voice.name}, está a agir como si até ${when}. As alterações terão o nome dessa pessoa.\n\nO motivo indicado:\n${notice.reason}`,
  });
}

/**
 * What owners of the bases a person can reach are told when an
 * administrator acts as that person (ADR 0189): one mail listing every
 * such base, so an owner of several is not flooded.
 */
export type ActingAsBasesNotice = {
  adminName: string;
  personName: string;
  reason: string;
  until: Date;
  baseNames: readonly string[];
};

export function actingAsBasesMailSubject(voice: MailVoice): string {
  return `${voice.name}${subjectSeparator(voice.locale)}${phrase(voice.locale, {
    en: "an administrator is acting on your bases",
    fr: "un administrateur agit sur vos bases",
    de: "ein Administrator handelt in Ihren Basen",
    es: "un administrador actúa en sus bases",
    pt: "um administrador está a agir nas suas bases",
  })}`;
}

export function actingAsBasesMailBody(
  voice: MailVoice,
  notice: ActingAsBasesNotice,
): string {
  const when = moment(voice, notice.until);
  const listed = notice.baseNames.map((name) => `• ${name}`).join("\n");
  return phrase(voice.locale, {
    en: `${notice.adminName}, an administrator of ${voice.name}, is acting as ${notice.personName} until ${when}. That person can reach the following bases of yours:\n${listed}\n\nThe reason they gave:\n${notice.reason}\n\nIt is written to the instance's sign-in trail.`,
    fr: `${notice.adminName}, qui administre ${voice.name}, agit en tant que ${notice.personName} jusqu’au ${when}. Cette personne peut atteindre vos bases suivantes\u00a0:\n${listed}\n\nLa raison donnée\u00a0:\n${notice.reason}\n\nC’est inscrit au journal de connexion de l’instance.`,
    de: `${notice.adminName}, Administrator von ${voice.name}, handelt bis zum ${when} im Namen von ${notice.personName}. Diese Person hat Zugang zu folgenden Ihrer Basen:\n${listed}\n\nDer angegebene Grund:\n${notice.reason}\n\nDies ist im Anmeldeprotokoll der Instanz festgehalten.`,
    es: `${notice.adminName}, administrador de ${voice.name}, actúa como ${notice.personName} hasta el ${when}. Esa persona tiene acceso a estas bases de usted:\n${listed}\n\nEl motivo indicado:\n${notice.reason}\n\nQueda anotado en el registro de inicios de sesión de la instancia.`,
    pt: `${notice.adminName}, administrador de ${voice.name}, está a agir como ${notice.personName} até ${when}. Essa pessoa tem acesso às seguintes bases suas:\n${listed}\n\nO motivo indicado:\n${notice.reason}\n\nFica anotado no registo de inícios de sessão da instância.`,
  });
}

export function testMailSubject(voice: MailVoice): string {
  return `${voice.name}${subjectSeparator(voice.locale)}${phrase(voice.locale, {
    en: "test message",
    fr: "message de test",
    de: "Testnachricht",
    es: "mensaje de prueba",
    pt: "mensagem de teste",
  })}`;
}

export function testMailBody(voice: MailVoice): string {
  return phrase(voice.locale, {
    en: "This message confirms that this instance can send email.",
    fr: "Ce message confirme que cette instance envoie bien ses emails.",
    de: "Diese Nachricht bestätigt, dass diese Instanz E-Mails senden kann.",
    es: "Este mensaje confirma que esta instancia puede enviar correos.",
    pt: "Esta mensagem confirma que esta instância consegue enviar e-mails.",
  });
}

/** Fixed footer on an administrator's notice to accounts (ADR 0052). */
export function operatorMailFooter(voice: MailVoice): string {
  return phrase(voice.locale, {
    en: `This message was sent by an administrator of your ${voice.name} instance.`,
    fr: `Ce message a été envoyé par un administrateur de votre instance ${voice.name}.`,
    de: `Diese Nachricht wurde von einem Administrator Ihrer Instanz ${voice.name} gesendet.`,
    es: `Este mensaje lo ha enviado un administrador de su instancia ${voice.name}.`,
    pt: `Esta mensagem foi enviada por um administrador da sua instância ${voice.name}.`,
  });
}

export function operatorMailText(voice: MailVoice, body: string): string {
  return `${body.trimEnd()}\n\n—\n${operatorMailFooter(voice)}`;
}

/**
 * What a base's owners are told of a role given on it, or of what a rule of
 * it reads: a person's values changed, an attribute removed
 * (`tellOwnersOfRole`).
 */
export type RoleGivenNotice = {
  gift: RoleGift;
  actor: string;
  base: string;
  /** Whom it went to, and by which group, when the gift names them. */
  person: string;
  group: string;
  link: string;
};

export function roleGivenMail(
  voice: MailVoice,
  notice: RoleGivenNotice,
): { subject: string; text: string } {
  const said = `${notice.actor} ${whatWasDone(voice.locale, notice)}`;
  const more = moreOfIt(voice.locale, notice.gift);
  return {
    subject: `${voice.name}${subjectSeparator(voice.locale)}${said}`,
    text: [`${said}.`, ...(more ? [more] : []), notice.link].join("\n\n"),
  };
}

/** What someone is told of the role they were given (`tellOfTheirRole`). */
export function yourRoleMail(
  voice: MailVoice,
  notice: {
    actor: string;
    base: string;
    /** The one table of the base it is on, when it is on one alone. */
    table: string | undefined;
    role: string;
    link: string;
  },
): { subject: string; text: string } {
  const { actor, table } = notice;
  const { locale } = voice;
  const base = tableQuoted(locale, notice.base);
  const where = table ? tableOfBase(locale, table, base) : base;
  const role = roleName(locale, notice.role);
  const said = phrase(locale, {
    en: `${actor} gave you a role on ${where} (${role})`,
    fr: `${actor} vous a donné un rôle sur ${where} (${role})`,
    de: `${actor} hat Ihnen eine Rolle in ${where} gegeben (${role})`,
    es: `${actor} le ha dado un rol en ${where} (${role})`,
    pt: `${actor} atribuiu-lhe um papel em ${where} (${role})`,
  });
  return {
    subject: `${voice.name}${subjectSeparator(locale)}${said}`,
    text: `${said}.\n\n${notice.link}`,
  };
}

function tableOfBase(locale: MailLocale, table: string, base: string): string {
  const quoted = tableQuoted(locale, table);
  return phrase(locale, {
    en: `${quoted}, in ${base}`,
    fr: `${quoted}, dans ${base}`,
    de: `${quoted} (${base})`,
    es: `${quoted}, en ${base}`,
    pt: `${quoted}, em ${base}`,
  });
}

/** After who did it: what they did, in the words of its kind. */
function whatWasDone(locale: MailLocale, notice: RoleGivenNotice): string {
  const { gift } = notice;
  if (gift.to === "values") return valuesChanged(locale, gift, notice);
  if (gift.to === "everyone") return attributeRemoved(locale, gift, notice);
  return roleGiven(locale, gift, notice);
}

/** Under it: the reason given, or what an attribute removed does to a rule. */
function moreOfIt(locale: MailLocale, gift: RoleGift): string | undefined {
  if (gift.to === "values" && gift.reason) {
    return phrase(locale, {
      en: `The reason they gave:\n${gift.reason}`,
      fr: `La raison donnée\u00a0:\n${gift.reason}`,
      de: `Der angegebene Grund:\n${gift.reason}`,
      es: `El motivo indicado:\n${gift.reason}`,
      pt: `O motivo indicado:\n${gift.reason}`,
    });
  }
  return gift.to === "everyone"
    ? phrase(locale, {
        en: "The rule's condition that names it keeps no row now: compare with something else, or remove the condition.",
        fr: "La condition de la règle qui le nomme ne garde plus aucune ligne\u00a0: comparez avec autre chose, ou retirez la condition.",
        de: "Die Bedingung der Regel, die es nennt, lässt jetzt keine Zeile mehr durch: Vergleichen Sie mit etwas anderem, oder entfernen Sie die Bedingung.",
        es: "La condición de la regla que lo nombra ya no conserva ninguna fila: compare con otra cosa o quite la condición.",
        pt: "A condição da regra que o refere já não mostra nenhuma linha: compare com outra coisa ou remova a condição.",
      })
    : undefined;
}

/** After who did it: the role given, to whom, on which base. */
function roleGiven(
  locale: MailLocale,
  gift: Exclude<RoleGift, { to: "values" | "everyone" }>,
  { base, person, group }: RoleGivenNotice,
): string {
  const quoted = tableQuoted(locale, base);
  const given = "role" in gift ? gift.role : null;
  const role = given
    ? ` (${roleName(locale, typeof given === "string" ? given : given.name)})`
    : "";
  if (gift.to === "member") {
    // A group with no role on the base holds one on some of its tables.
    const where = phrase(locale, {
      en: given ? `on ${quoted}` : `on tables of ${quoted}`,
      fr: given ? `sur ${quoted}` : `sur des tables de ${quoted}`,
      de: given ? `in ${quoted}` : `in Tabellen von ${quoted}`,
      es: given ? `en ${quoted}` : `en tablas de ${quoted}`,
      pt: given ? `em ${quoted}` : `em tabelas de ${quoted}`,
    });
    return phrase(locale, {
      en: `added ${person} to the group ${group}, which has a role ${where}${role}`,
      fr: `a ajouté ${person} au groupe ${group}, qui a un rôle ${where}${role}`,
      de: `hat ${person} zur Gruppe ${group} hinzugefügt, die eine Rolle ${where} hat${role}`,
      es: `ha añadido a ${person} al grupo ${group}, que tiene un rol ${where}${role}`,
      pt: `adicionou ${person} ao grupo ${group}, que tem um papel ${where}${role}`,
    });
  }
  const to =
    gift.to === "people"
      ? peopleGiven(locale, gift.count)
      : phrase(locale, {
          en: gift.to === "group" ? `the group ${group}` : person,
          fr: gift.to === "group" ? `au groupe ${group}` : `à ${person}`,
          de: gift.to === "group" ? `der Gruppe ${group}` : person,
          es: gift.to === "group" ? `al grupo ${group}` : `a ${person}`,
          pt: gift.to === "group" ? `ao grupo ${group}` : `a ${person}`,
        });
  return phrase(locale, {
    en: `gave ${to} a role on ${quoted}${role}`,
    fr: `a donné ${to} un rôle sur ${quoted}${role}`,
    de: `hat ${to} eine Rolle in ${quoted} gegeben${role}`,
    es: `ha dado ${to} un rol en ${quoted}${role}`,
    pt: `atribuiu ${to} um papel em ${quoted}${role}`,
  });
}

function peopleGiven(locale: MailLocale, people: number): string {
  const count = numberIn(locale, people);
  const one = oneIn(locale, people);
  return phrase(locale, {
    en: one ? `${count} person` : `${count} people`,
    fr: one ? `à ${count} personne` : `à ${count} personnes`,
    de: one ? `${count} Person` : `${count} Personen`,
    es: one ? `a ${count} persona` : `a ${count} personas`,
    pt: one ? `a ${count} pessoa` : `a ${count} pessoas`,
  });
}

/** After who did it: the values changed, theirs when they gave a reason. */
function valuesChanged(
  locale: MailLocale,
  { attributes, reason }: Extract<RoleGift, { to: "values" }>,
  { base, person }: RoleGivenNotice,
): string {
  const quoted = tableQuoted(locale, base);
  return phrase(locale, {
    en: `changed ${reason ? `their own ${attributes}` : `the ${attributes} of ${person}`}, which a rule of ${quoted} reads`,
    fr: `a changé ${reason ? "ses propres valeurs" : `les valeurs de ${person}`} pour ${attributes}, lues par une règle de ${quoted}`,
    de: `hat ${reason ? "eigene Attribute" : `Attribute von ${person}`} geändert (${attributes}), die eine Regel von ${quoted} liest`,
    es: `ha cambiado ${reason ? "sus propios atributos" : `atributos de ${person}`} (${attributes}), que lee una regla de ${quoted}`,
    pt: `alterou ${reason ? "os seus próprios atributos" : `atributos de ${person}`} (${attributes}), que uma regra de ${quoted} lê`,
  });
}

/** After who did it: the attribute removed, which a rule of the base reads. */
function attributeRemoved(
  locale: MailLocale,
  { removed }: Extract<RoleGift, { to: "everyone" }>,
  { base }: RoleGivenNotice,
): string {
  const quoted = tableQuoted(locale, base);
  return phrase(locale, {
    en: `removed the attribute ${removed}, which a rule of ${quoted} reads`,
    fr: `a retiré l’attribut ${removed}, lu par une règle de ${quoted}`,
    de: `hat das Attribut ${removed} entfernt, das eine Regel von ${quoted} liest`,
    es: `ha quitado el atributo ${removed}, que lee una regla de ${quoted}`,
    pt: `removeu o atributo ${removed}, que uma regra de ${quoted} lê`,
  });
}

/** What the security mails tell the person (ADR 0043). */
export type SecurityNotice =
  | { kind: "locked"; failures: number; until: Date | null }
  | { kind: "password_changed" }
  | { kind: "address_changed" }
  | { kind: "factors_removed" }
  | { kind: "factor_added"; method: "totp" | "webauthn" | "email" | "backup" }
  | { kind: "sso_linked" }
  | { kind: "inactive_soon"; days: number; disableAt: Date }
  | { kind: "inactive_disabled"; days: number };

/** A day of the instance, as the person reads it. */
function dayOf({ locale, timeZone }: Clock, date: Date): string {
  return new Intl.DateTimeFormat(intlTag(locale), {
    dateStyle: "long",
    timeZone,
  }).format(date);
}

/** A date and time, as the person reads it, and how far from UTC it is told. */
export function moment({ locale, timeZone }: Clock, date: Date): string {
  const text = new Intl.DateTimeFormat(intlTag(locale), {
    dateStyle: "long",
    timeStyle: "short",
    timeZone,
  }).format(date);
  return `${text} ${zoneOffset({ locale, timeZone }, date)}`;
}

/** `UTC`, `GMT+1` or `UTC+1`, as the language writes it: never a bare hour. */
function zoneOffset({ locale, timeZone }: Clock, date: Date): string {
  if (timeZone === "UTC") return "UTC";
  const parts = new Intl.DateTimeFormat(intlTag(locale), {
    timeZone,
    timeZoneName: "shortOffset",
  }).formatToParts(date);
  return parts.find(({ type }) => type === "timeZoneName")?.value ?? timeZone;
}

export function securityMailSubject(
  voice: MailVoice,
  notice: SecurityNotice,
): string {
  const subjects: Record<MailLocale, Record<SecurityNotice["kind"], string>> = {
    en: {
      locked: "your account is locked",
      password_changed: "your password was changed",
      address_changed: "the address of your account was changed",
      factors_removed: "your second factors were removed",
      factor_added: "a second factor was added to your account",
      sso_linked: "your account was linked to an identity provider",
      inactive_soon: "your account will soon be disabled",
      inactive_disabled: "your account is disabled",
    },
    fr: {
      locked: "votre compte est verrouillé",
      password_changed: "votre mot de passe a changé",
      address_changed: "l’adresse de votre compte a changé",
      factors_removed: "vos seconds facteurs ont été retirés",
      factor_added: "un second facteur a été ajouté à votre compte",
      sso_linked: "votre compte est lié à un fournisseur d’identité",
      inactive_soon: "votre compte sera bientôt désactivé",
      inactive_disabled: "votre compte est désactivé",
    },
    de: {
      locked: "Ihr Konto ist gesperrt",
      password_changed: "Ihr Passwort wurde geändert",
      address_changed: "die Adresse Ihres Kontos wurde geändert",
      factors_removed: "Ihre zweiten Faktoren wurden entfernt",
      factor_added: "Ihrem Konto wurde ein zweiter Faktor hinzugefügt",
      sso_linked: "Ihr Konto wurde mit einem Identitätsanbieter verknüpft",
      inactive_soon: "Ihr Konto wird bald deaktiviert",
      inactive_disabled: "Ihr Konto ist deaktiviert",
    },
    es: {
      locked: "su cuenta está bloqueada",
      password_changed: "su contraseña ha cambiado",
      address_changed: "la dirección de su cuenta ha cambiado",
      factors_removed: "se han quitado sus segundos factores",
      factor_added: "se ha añadido un segundo factor a su cuenta",
      sso_linked: "su cuenta se ha vinculado a un proveedor de identidad",
      inactive_soon: "su cuenta se desactivará pronto",
      inactive_disabled: "su cuenta está desactivada",
    },
    pt: {
      locked: "a sua conta está bloqueada",
      password_changed: "a sua palavra-passe foi alterada",
      address_changed: "o endereço da sua conta foi alterado",
      factors_removed: "os seus segundos fatores foram removidos",
      factor_added: "foi adicionado um segundo fator à sua conta",
      sso_linked: "a sua conta foi ligada a um fornecedor de identidade",
      inactive_soon: "a sua conta será desativada em breve",
      inactive_disabled: "a sua conta está desativada",
    },
  };
  return `${voice.name}${subjectSeparator(voice.locale)}${subjects[voice.locale][notice.kind]}`;
}

/** What each security mail ends with, but those that need no alarm. */
const IF_NOT_YOU: Record<MailLocale, string> = {
  en: "If it was not you, tell your administrator at once.",
  fr: "Si ce n’était pas vous, prévenez votre administrateur sans attendre.",
  de: "Wenn Sie das nicht waren, informieren Sie umgehend Ihren Administrator.",
  es: "Si no ha sido usted, avise a su administrador de inmediato.",
  pt: "Se não foi o próprio, avise já o administrador.",
};

const ADDED_FACTORS: Record<
  MailLocale,
  Record<Extract<SecurityNotice, { kind: "factor_added" }>["method"], string>
> = {
  en: {
    totp: "an authenticator app",
    webauthn: "a passkey",
    email: "a code by email",
    backup: "new backup codes, which replace the earlier ones",
  },
  fr: {
    totp: "une application d’authentification",
    webauthn: "une clé d’accès",
    email: "un code par email",
    backup: "de nouveaux codes de secours, qui remplacent les précédents",
  },
  de: {
    totp: "eine Authentifizierungs-App",
    webauthn: "ein Passkey",
    email: "ein Code per E-Mail",
    backup: "neue Wiederherstellungscodes, die die bisherigen ersetzen",
  },
  es: {
    totp: "una aplicación de autenticación",
    webauthn: "una llave de acceso",
    email: "un código por correo",
    backup: "códigos de recuperación nuevos, que sustituyen a los anteriores",
  },
  pt: {
    totp: "uma aplicação de autenticação",
    webauthn: "uma chave de acesso",
    email: "um código por e-mail",
    backup: "novos códigos de recuperação, que substituem os anteriores",
  },
};

export function securityMailBody(
  voice: MailVoice,
  notice: SecurityNotice,
): string {
  const { locale, name } = voice;
  const warn = IF_NOT_YOU[locale];
  switch (notice.kind) {
    case "locked": {
      const failures = numberIn(locale, notice.failures);
      const until = notice.until ? moment(voice, notice.until) : null;
      return phrase(locale, {
        en: `After ${failures} failed sign-in attempts, your ${name} account is locked ${until ? `until ${until}` : "until an administrator unlocks it"}.\n\nIf it was not you, someone may be trying your password: tell your administrator.`,
        fr: `Après ${failures} essais de connexion manqués, votre compte ${name} est verrouillé ${until ? `jusqu’au ${until}` : "jusqu’à ce qu’un administrateur le déverrouille"}.\n\nSi ce n’était pas vous, quelqu’un essaie peut-être votre mot de passe\u00a0: prévenez votre administrateur.`,
        de: `Nach ${failures} fehlgeschlagenen Anmeldeversuchen ist Ihr Konto bei ${name} gesperrt, ${until ? `bis zum ${until}` : "bis ein Administrator es entsperrt"}.\n\nWenn Sie das nicht waren, versucht möglicherweise jemand, Ihr Passwort zu erraten: Informieren Sie Ihren Administrator.`,
        es: `Tras ${failures} intentos de inicio de sesión fallidos, su cuenta de ${name} está bloqueada ${until ? `hasta el ${until}` : "hasta que un administrador la desbloquee"}.\n\nSi no ha sido usted, puede que alguien esté probando su contraseña: avise a su administrador.`,
        pt: `Após ${failures} tentativas de início de sessão falhadas, a sua conta em ${name} está bloqueada ${until ? `até ${until}` : "até um administrador a desbloquear"}.\n\nSe não foi o próprio, alguém pode estar a tentar adivinhar a palavra-passe: avise o administrador.`,
      });
    }
    case "password_changed":
      return phrase(locale, {
        en: `The password of your ${name} account was just changed, and your other sessions ended.\n\n${warn}`,
        fr: `Le mot de passe de votre compte ${name} vient de changer, et vos autres sessions ont pris fin.\n\n${warn}`,
        de: `Das Passwort Ihres Kontos bei ${name} wurde gerade geändert, und Ihre anderen Sitzungen wurden beendet.\n\n${warn}`,
        es: `La contraseña de su cuenta de ${name} acaba de cambiar, y sus otras sesiones han terminado.\n\n${warn}`,
        pt: `A palavra-passe da sua conta em ${name} acabou de ser alterada e as outras sessões terminaram.\n\n${warn}`,
      });
    // To the address left, which the change may have been made to silence.
    case "address_changed":
      return phrase(locale, {
        en: `The address of your ${name} account was just changed to another: this one no longer signs you in, and no longer gets its mail.\n\nIf you did not expect it, tell your administrator at once.`,
        fr: `L’adresse de votre compte ${name} vient d’être remplacée par une autre\u00a0: celle-ci n’ouvre plus le compte et n’en reçoit plus les emails.\n\nSi vous ne vous y attendiez pas, prévenez votre administrateur sans attendre.`,
        de: `Die Adresse Ihres Kontos bei ${name} wurde gerade durch eine andere ersetzt: Diese hier öffnet das Konto nicht mehr und erhält keine E-Mails mehr dazu.\n\nWenn Sie das nicht erwartet haben, informieren Sie umgehend Ihren Administrator.`,
        es: `La dirección de su cuenta de ${name} acaba de sustituirse por otra: esta ya no abre la cuenta ni recibe sus correos.\n\nSi no lo esperaba, avise a su administrador de inmediato.`,
        pt: `O endereço da sua conta em ${name} acabou de ser substituído por outro: este já não abre a conta nem recebe os seus e-mails.\n\nSe não o esperava, avise já o administrador.`,
      });
    case "factors_removed":
      return phrase(locale, {
        en: `An administrator removed the second factors of your ${name} account (authenticator app, passkeys, backup codes). Set one up again at your next sign-in.\n\n${warn}`,
        fr: `Un administrateur a retiré les seconds facteurs de votre compte ${name} (application d’authentification, clés d’accès, codes de secours). Configurez-en un à votre prochaine connexion.\n\n${warn}`,
        de: `Ein Administrator hat die zweiten Faktoren Ihres Kontos bei ${name} entfernt (Authentifizierungs-App, Passkeys, Wiederherstellungscodes). Richten Sie bei der nächsten Anmeldung wieder einen ein.\n\n${warn}`,
        es: `Un administrador ha quitado los segundos factores de su cuenta de ${name} (aplicación de autenticación, llaves de acceso, códigos de recuperación). Configure uno de nuevo en su próximo inicio de sesión.\n\n${warn}`,
        pt: `Um administrador removeu os segundos fatores da sua conta em ${name} (aplicação de autenticação, chaves de acesso, códigos de recuperação). Configure um de novo no próximo início de sessão.\n\n${warn}`,
      });
    case "factor_added": {
      const method = ADDED_FACTORS[locale][notice.method];
      return phrase(locale, {
        en: `A second factor was just added to your ${name} account: ${method}.\n\n${warn}`,
        fr: `Un second facteur vient d’être ajouté à votre compte ${name}\u00a0: ${method}.\n\n${warn}`,
        de: `Ihrem Konto bei ${name} wurde gerade ein zweiter Faktor hinzugefügt: ${method}.\n\n${warn}`,
        es: `Se acaba de añadir un segundo factor a su cuenta de ${name}: ${method}.\n\n${warn}`,
        pt: `Acabou de ser adicionado um segundo fator à sua conta em ${name}: ${method}.\n\n${warn}`,
      });
    }
    case "sso_linked":
      return phrase(locale, {
        en: `Your ${name} account was just linked to an identity at your sign-on provider, which now opens this account.\n\n${warn}`,
        fr: `Votre compte ${name} vient d’être lié à une identité de votre fournisseur d’authentification\u00a0: celle-ci ouvre désormais ce compte.\n\n${warn}`,
        de: `Ihr Konto bei ${name} wurde gerade mit einer Identität Ihres Identitätsanbieters verknüpft, die nun dieses Konto öffnet.\n\n${warn}`,
        es: `Su cuenta de ${name} acaba de vincularse a una identidad de su proveedor de identidad, que ahora abre esta cuenta.\n\n${warn}`,
        pt: `A sua conta em ${name} acabou de ser ligada a uma identidade do seu fornecedor de identidade, que passa a abrir esta conta.\n\n${warn}`,
      });
    case "inactive_soon": {
      const by = moment(voice, notice.disableAt);
      const days = numberIn(locale, notice.days);
      return phrase(locale, {
        en: `Your ${name} account has not been used for a long time. Unless you sign in by ${by}, it will be disabled, as any account unused for ${days} days is on this instance.\n\nTo keep it, just sign in.`,
        fr: `Votre compte ${name} n’a pas servi depuis longtemps. Sans connexion d’ici le ${by}, il sera désactivé, comme tout compte inutilisé pendant ${days} jours sur cette instance.\n\nPour le garder, connectez-vous simplement.`,
        de: `Ihr Konto bei ${name} wurde lange nicht verwendet. Wenn Sie sich nicht bis zum ${by} anmelden, wird es deaktiviert, wie jedes Konto, das auf dieser Instanz ${days} Tage ungenutzt bleibt.\n\nUm es zu behalten, melden Sie sich einfach an.`,
        es: `Su cuenta de ${name} lleva mucho tiempo sin usarse. Si no inicia sesión antes del ${by}, se desactivará, como cualquier cuenta sin uso durante ${days} días en esta instancia.\n\nPara conservarla, inicie sesión.`,
        pt: `A sua conta em ${name} não é usada há muito tempo. Se não iniciar sessão até ${by}, será desativada, como qualquer conta sem uso durante ${days} dias nesta instância.\n\nPara a manter, inicie sessão.`,
      });
    }
    case "inactive_disabled": {
      const days = numberIn(locale, notice.days);
      return phrase(locale, {
        en: `Your ${name} account was not used for ${days} days: it is disabled, and its API tokens stop working. Its data stays.\n\nTo get it back, ask an administrator to enable it again.`,
        fr: `Votre compte ${name} n’a pas servi depuis ${days} jours\u00a0: il est désactivé, et ses jetons d’API ne fonctionnent plus. Ses données restent en place.\n\nPour le retrouver, demandez à un administrateur de le réactiver.`,
        de: `Ihr Konto bei ${name} wurde ${days} Tage nicht verwendet: Es ist deaktiviert, und seine API-Token funktionieren nicht mehr. Die Daten bleiben erhalten.\n\nUm es zurückzubekommen, bitten Sie einen Administrator, es wieder zu aktivieren.`,
        es: `Su cuenta de ${name} no se ha usado durante ${days} días: está desactivada y sus tokens de API dejan de funcionar. Los datos se conservan.\n\nPara recuperarla, pida a un administrador que la active de nuevo.`,
        pt: `A sua conta em ${name} não foi usada durante ${days} dias: está desativada e os tokens de API deixam de funcionar. Os dados mantêm-se.\n\nPara a recuperar, peça a um administrador que a volte a ativar.`,
      });
    }
  }
}

/**
 * A notice before a role ends (ADR 0148): to whom the role is given, or to
 * whoever may change it, with the instant it gives nothing from. A role
 * on a base or a table is named by its key or a made role's name; a role
 * of Administration that ends is never an administrator's.
 */
export type RoleEndingNotice = {
  endsAt: Date;
  to: "holder" | "manager";
  link: string;
} & (
  | {
      scope: "instance";
      role: Exclude<InstanceCaller, "administrator">;
      person: string;
    }
  | {
      scope: "base" | "table";
      role: string;
      base: string;
      table?: string;
      /** Whose it is, for whoever may change it: a person or a group. */
      person?: string;
      group?: string;
    }
);

const ADMINISTRATION_ROLES: Record<
  MailLocale,
  Record<Exclude<InstanceCaller, "administrator">, string>
> = {
  en: {
    support: "support role",
    auditor: "auditor role",
    account_manager: "account manager role",
    source_manager: "source manager role",
  },
  fr: {
    support: "rôle de support",
    auditor: "rôle d’auditeur",
    account_manager: "rôle de gestionnaire des comptes",
    source_manager: "rôle de gestionnaire des sources",
  },
  de: {
    support: "Support-Rolle",
    auditor: "Rolle „Auditor“",
    account_manager: "Rolle „Kontoverwaltung“",
    source_manager: "Rolle „Quellenverwaltung“",
  },
  es: {
    support: "rol de soporte",
    auditor: "rol de auditor",
    account_manager: "rol de gestor de cuentas",
    source_manager: "rol de gestor de fuentes",
  },
  pt: {
    support: "papel de suporte",
    auditor: "papel de auditor",
    account_manager: "papel de gestor de contas",
    source_manager: "papel de gestor de fontes",
  },
};

export function roleEndingMail(
  voice: MailVoice,
  notice: RoleEndingNotice,
): { subject: string; text: string } {
  const from = moment(voice, notice.endsAt);
  const said = (subject: string, body: string) => ({
    subject: `${voice.name}${subjectSeparator(voice.locale)}${subject}`,
    text: body,
  });
  if (notice.scope === "instance") {
    const role = ADMINISTRATION_ROLES[voice.locale][notice.role];
    if (notice.to === "holder") {
      return said(
        phrase(voice.locale, {
          en: `your ${role} ends soon`,
          fr: `votre ${role} prend bientôt fin`,
          de: `Ihre ${role} endet bald`,
          es: `su ${role} termina pronto`,
          pt: `o seu ${role} termina em breve`,
        }),
        phrase(voice.locale, {
          en: `Your ${role} on ${voice.name} gives nothing from ${from}.\n\nTo keep it, ask an administrator.\n\n${notice.link}`,
          fr: `Votre ${role} sur ${voice.name} ne donnera plus rien à partir du ${from}.\n\nPour le garder, demandez-le à un administrateur.\n\n${notice.link}`,
          de: `Ihre ${role} in ${voice.name} gilt ab dem ${from} nicht mehr.\n\nUm sie zu behalten, bitten Sie einen Administrator darum.\n\n${notice.link}`,
          es: `Su ${role} en ${voice.name} deja de tener efecto a partir del ${from}.\n\nPara conservarlo, pídaselo a un administrador.\n\n${notice.link}`,
          pt: `O seu ${role} em ${voice.name} deixa de valer a partir de ${from}.\n\nPara o manter, peça-o a um administrador.\n\n${notice.link}`,
        }),
      );
    }
    return said(
      phrase(voice.locale, {
        en: `the ${role} of ${notice.person} ends soon`,
        fr: `le ${role} donné à ${notice.person} prend bientôt fin`,
        de: `die ${role} von ${notice.person} endet bald`,
        es: `el ${role} de ${notice.person} termina pronto`,
        pt: `o ${role} de ${notice.person} termina em breve`,
      }),
      phrase(voice.locale, {
        en: `The ${role} of ${notice.person} gives nothing from ${from}.\n\nTo keep it, give it another end, or none, on their page:\n${notice.link}`,
        fr: `Le ${role} donné à ${notice.person} ne donnera plus rien à partir du ${from}.\n\nPour le garder, donnez-lui une autre fin, ou aucune, sur sa page\u00a0:\n${notice.link}`,
        de: `Die ${role} von ${notice.person} gilt ab dem ${from} nicht mehr.\n\nUm sie zu erhalten, legen Sie auf der Seite der Person ein anderes Enddatum fest oder keines:\n${notice.link}`,
        es: `El ${role} de ${notice.person} deja de tener efecto a partir del ${from}.\n\nPara conservarlo, póngale otra fecha de fin, o ninguna, en la página de esa persona:\n${notice.link}`,
        pt: `O ${role} de ${notice.person} deixa de valer a partir de ${from}.\n\nPara o manter, defina outra data de fim, ou nenhuma, na página dessa pessoa:\n${notice.link}`,
      }),
    );
  }
  const where = tableQuoted(
    voice.locale,
    notice.table ? `${notice.base} › ${notice.table}` : notice.base,
  );
  const role = roleName(voice.locale, notice.role);
  if (notice.to === "holder") {
    return said(
      phrase(voice.locale, {
        en: `your role on ${where} ends soon`,
        fr: `votre rôle sur ${where} prend bientôt fin`,
        de: `Ihre Rolle in ${where} endet bald`,
        es: `su rol en ${where} termina pronto`,
        pt: `o seu papel em ${where} termina em breve`,
      }),
      phrase(voice.locale, {
        en: `Your role on ${where} (${role}) gives nothing from ${from}.\n\nTo keep it, ask whoever manages the base's members.\n\n${notice.link}`,
        fr: `Votre rôle sur ${where} (${role}) ne donnera plus rien à partir du ${from}.\n\nPour le garder, demandez-le à qui gère les membres de la base.\n\n${notice.link}`,
        de: `Ihre Rolle in ${where} (${role}) gilt ab dem ${from} nicht mehr.\n\nUm sie zu behalten, bitten Sie die Person, die die Mitglieder der Basis verwaltet.\n\n${notice.link}`,
        es: `Su rol en ${where} (${role}) deja de tener efecto a partir del ${from}.\n\nPara conservarlo, pídaselo a quien gestiona los miembros de la base.\n\n${notice.link}`,
        pt: `O seu papel em ${where} (${role}) deixa de valer a partir de ${from}.\n\nPara o manter, peça-o a quem gere os membros da base.\n\n${notice.link}`,
      }),
    );
  }
  const whose = phrase(voice.locale, {
    en: notice.group ? `the group ${notice.group}` : (notice.person ?? "—"),
    fr: notice.group
      ? `au groupe ${notice.group}`
      : `à ${notice.person ?? "—"}`,
    de: notice.group
      ? `der Gruppe ${notice.group}`
      : `von ${notice.person ?? "—"}`,
    es: notice.group
      ? `del grupo ${notice.group}`
      : `de ${notice.person ?? "—"}`,
    pt: notice.group
      ? `do grupo ${notice.group}`
      : `de ${notice.person ?? "—"}`,
  });
  return said(
    phrase(voice.locale, {
      en: `the role of ${whose} on ${where} ends soon`,
      fr: `le rôle donné ${whose} sur ${where} prend bientôt fin`,
      de: `die Rolle ${whose} in ${where} endet bald`,
      es: `el rol ${whose} en ${where} termina pronto`,
      pt: `o papel ${whose} em ${where} termina em breve`,
    }),
    phrase(voice.locale, {
      en: `The role of ${whose} on ${where} (${role}) gives nothing from ${from}.\n\nTo keep it, give it another end, or none, where it is given:\n${notice.link}`,
      fr: `Le rôle donné ${whose} sur ${where} (${role}) ne donnera plus rien à partir du ${from}.\n\nPour le garder, donnez-lui une autre fin, ou aucune, là où il est donné\u00a0:\n${notice.link}`,
      de: `Die Rolle ${whose} in ${where} (${role}) gilt ab dem ${from} nicht mehr.\n\nUm sie zu erhalten, legen Sie dort, wo sie vergeben wurde, ein anderes Enddatum fest oder keines:\n${notice.link}`,
      es: `El rol ${whose} en ${where} (${role}) deja de tener efecto a partir del ${from}.\n\nPara conservarlo, póngale otra fecha de fin, o ninguna, donde se ha otorgado:\n${notice.link}`,
      pt: `O papel ${whose} em ${where} (${role}) deixa de valer a partir de ${from}.\n\nPara o manter, defina outra data de fim, ou nenhuma, onde foi atribuído:\n${notice.link}`,
    }),
  );
}

/**
 * Roles to review (ADR 0150): to whoever has lines of a review to answer,
 * when it starts and three days before its last day. Those who manage a
 * base's members answer on the review's page, administrators in
 * Administration. `dueAt` is the instant after its last day: the midnight
 * that follows it where whoever started the review was.
 */
export type AccessReviewNotice = {
  review: string;
  dueAt: Date;
  count: number;
  link: string;
  when: "started" | "reminder";
  to: "manager" | "administrator";
  /** Of those roles, how many only an administrator may review. */
  alone: number;
};

/**
 * How long before a review ends its mail reads the day. The mail does not
 * know the zone whose midnight ends it: ten hours earlier, UTC is on the
 * review's last day for a midnight of any zone from Hawaii (ten hours
 * behind UTC) to New Zealand (thirteen ahead).
 */
const LAST_DAY_LEAD_MS = 10 * 60 * 60 * 1000 + 1;

/**
 * What a review leaves to administrators alone, in a sentence of its own:
 * their own part among roles the managers of the bases answer too.
 */
function aloneSaid(locale: MailLocale, notice: AccessReviewNotice): string {
  if (notice.alone === 0) return "";
  const some = numberIn(locale, notice.alone);
  const all = notice.alone === notice.count;
  const one = oneIn(locale, notice.alone);
  return ` ${phrase(locale, {
    en: `Only an administrator can review ${all ? (one ? "it" : "them") : `${some} of them`}.`,
    fr: `Seul un administrateur peut ${all ? (one ? "le" : "les") : "en"} revoir${all ? "" : ` ${some}`}.`,
    de: all
      ? "Nur ein Administrator kann sie prüfen."
      : `Davon kann nur ein Administrator ${some} prüfen.`,
    es: `Solo un administrador puede ${all ? (one ? "revisarlo" : "revisarlos") : `revisar ${some} de ellos`}.`,
    pt: `Só um administrador ${all ? (one ? "o pode rever" : "os pode rever") : `pode rever ${some} deles`}.`,
  })}`;
}

export function accessReviewMail(
  voice: MailVoice,
  notice: AccessReviewNotice,
): { subject: string; text: string } {
  const lastDay = dayOf(
    { locale: voice.locale, timeZone: "UTC" },
    new Date(notice.dueAt.getTime() - LAST_DAY_LEAD_MS),
  );
  const review = tableQuoted(voice.locale, notice.review);
  const said = (subject: string, body: string) => ({
    subject: `${voice.name}${subjectSeparator(voice.locale)}${subject}`,
    text: `${body}${aloneSaid(voice.locale, notice)}\n\n${notice.link}`,
  });
  const count = numberIn(voice.locale, notice.count);
  const one = oneIn(voice.locale, notice.count);
  const roles = phrase(voice.locale, {
    en: one ? `${count} role` : `${count} roles`,
    fr: one ? `${count} rôle` : `${count} rôles`,
    de: one ? `${count} Rolle` : `${count} Rollen`,
    es: one ? `${count} rol` : `${count} roles`,
    pt: one ? `${count} papel` : `${count} papéis`,
  });
  const where = phrase(voice.locale, {
    en:
      notice.to === "manager"
        ? "in the bases whose members you manage"
        : "in Administration",
    fr:
      notice.to === "manager"
        ? "dans les bases dont vous gérez les membres"
        : "dans l’Administration",
    de:
      notice.to === "manager"
        ? "in den Basen, deren Mitglieder Sie verwalten"
        : "in der Administration",
    es:
      notice.to === "manager"
        ? "en las bases cuyos miembros gestiona"
        : "en Administración",
    pt:
      notice.to === "manager"
        ? "nas bases cujos membros gere"
        : "na Administração",
  });
  const still = phrase(voice.locale, {
    en: one ? "is" : "are",
    fr: one ? "reste" : "restent",
    de: one ? "ist" : "sind",
    es: one ? "queda" : "quedan",
    pt: one ? "falta" : "faltam",
  });
  if (notice.when === "reminder") {
    return said(
      phrase(voice.locale, {
        en: `the access review ${review} ends soon`,
        fr: `la revue des accès ${review} se termine bientôt`,
        de: `die Zugriffsprüfung ${review} endet bald`,
        es: `la revisión de accesos ${review} termina pronto`,
        pt: `a revisão de acessos ${review} termina em breve`,
      }),
      phrase(voice.locale, {
        en: `The access review ${review} ends on ${lastDay}: ${roles} ${still} still to review ${where}. Keep each one or remove it.`,
        fr: `La revue des accès ${review} se termine le ${lastDay}\u00a0: ${roles} ${still} à revoir ${where}. Gardez chacun ou retirez-le.`,
        de: `Die Zugriffsprüfung ${review} endet am ${lastDay}: ${roles} ${still} ${where} noch zu prüfen. Behalten Sie jede Rolle bei oder entziehen Sie sie.`,
        es: `La revisión de accesos ${review} termina el ${lastDay}: ${roles} ${still} por revisar ${where}. Conserve o retire cada uno.`,
        pt: `A revisão de acessos ${review} termina em ${lastDay}: ${roles} ${still} por rever ${where}. Mantenha cada um ou retire-o.`,
      }),
    );
  }
  return said(
    phrase(voice.locale, {
      en: `${roles} to review for the access review ${review}`,
      fr: `${roles} à revoir pour la revue des accès ${review}`,
      de: `${roles} zu prüfen für die Zugriffsprüfung ${review}`,
      es: `${roles} por revisar para la revisión de accesos ${review}`,
      pt: `${roles} por rever para a revisão de acessos ${review}`,
    }),
    phrase(voice.locale, {
      en: `The access review ${review} asks you to review ${roles} ${where}, by ${lastDay}: keep each one or remove it.`,
      fr: `La revue des accès ${review} vous demande de revoir ${roles} ${where}, au plus tard le ${lastDay}\u00a0: gardez chacun ou retirez-le.`,
      de: `Die Zugriffsprüfung ${review} bittet Sie, ${roles} ${where} bis zum ${lastDay} zu prüfen: Behalten Sie jede Rolle bei oder entziehen Sie sie.`,
      es: `La revisión de accesos ${review} le pide revisar ${roles} ${where}, a más tardar el ${lastDay}: conserve o retire cada uno.`,
      pt: `A revisão de acessos ${review} pede-lhe que reveja ${roles} ${where}, até ${lastDay}: mantenha cada um ou retire-o.`,
    }),
  );
}

/** An open alert as a mail names it (ROADMAP #25). */
type MailedAlert = {
  kind: AlertKind;
  detail: Record<string, string | number | null>;
};

/** Why a source's watched tables could not be read, in its own words. */
function sourceLine(
  locale: MailLocale,
  name: string,
  trouble: ReturnType<typeof sourceTrouble>,
): string {
  switch (trouble) {
    case "silent":
      return phrase(locale, {
        en: `The source ${name} does not answer: its watched tables could not be read.`,
        fr: `La source ${name} ne répond pas\u00a0: ses tables surveillées n’ont pas pu être lues.`,
        de: `Die Quelle ${name} antwortet nicht: Ihre überwachten Tabellen konnten nicht gelesen werden.`,
        es: `La fuente ${name} no responde: no se han podido leer sus tablas vigiladas.`,
        pt: `A fonte ${name} não responde: as tabelas vigiadas não puderam ser lidas.`,
      });
    case "host":
      return phrase(locale, {
        en: `The host of the source ${name} is not allowed: its watched tables could not be read. The operator must allow it.`,
        fr: `L’hôte de la source ${name} n’est pas autorisé\u00a0: ses tables surveillées n’ont pas pu être lues. L’opérateur doit l’autoriser.`,
        de: `Der Host der Quelle ${name} ist nicht zugelassen: Ihre überwachten Tabellen konnten nicht gelesen werden. Der Betreiber muss ihn zulassen.`,
        es: `El host de la fuente ${name} no está permitido: no se han podido leer sus tablas vigiladas. El operador debe permitirlo.`,
        pt: `O anfitrião da fonte ${name} não é permitido: as tabelas vigiadas não puderam ser lidas. O operador tem de o permitir.`,
      });
    case "encryption":
      return phrase(locale, {
        en: `No secure connection could be made to the source ${name}: its watched tables could not be read. Check its certificate, and that it offers TLS.`,
        fr: `Aucune connexion sécurisée n’a pu être établie avec la source ${name}\u00a0: ses tables surveillées n’ont pas pu être lues. Vérifiez son certificat, et qu’elle propose TLS.`,
        de: `Mit der Quelle ${name} kam keine sichere Verbindung zustande: Ihre überwachten Tabellen konnten nicht gelesen werden. Prüfen Sie ihr Zertifikat und ob sie TLS anbietet.`,
        es: `No se ha podido establecer una conexión segura con la fuente ${name}: no se han podido leer sus tablas vigiladas. Compruebe su certificado y que ofrezca TLS.`,
        pt: `Não foi possível estabelecer uma ligação segura à fonte ${name}: as tabelas vigiadas não puderam ser lidas. Verifique o seu certificado e se oferece TLS.`,
      });
    case "sign_in":
      return phrase(locale, {
        en: `The source ${name} refuses the sign-in: its watched tables could not be read. Check the account, its password, and the addresses it may come from.`,
        fr: `La source ${name} refuse la connexion\u00a0: ses tables surveillées n’ont pas pu être lues. Vérifiez le compte, son mot de passe et les adresses d’où il peut se connecter.`,
        de: `Die Quelle ${name} lehnt die Anmeldung ab: Ihre überwachten Tabellen konnten nicht gelesen werden. Prüfen Sie das Konto, sein Passwort und die Adressen, von denen es sich anmelden darf.`,
        es: `La fuente ${name} rechaza el inicio de sesión: no se han podido leer sus tablas vigiladas. Compruebe la cuenta, su contraseña y las direcciones desde las que puede conectarse.`,
        pt: `A fonte ${name} recusa o início de sessão: as tabelas vigiadas não puderam ser lidas. Verifique a conta, a palavra-passe e os endereços de onde pode ligar-se.`,
      });
    case "database":
      return phrase(locale, {
        en: `The source ${name} answers, without the database it reads: its watched tables could not be read.`,
        fr: `La source ${name} répond, mais la base qu’elle lit n’y est plus\u00a0: ses tables surveillées n’ont pas pu être lues.`,
        de: `Die Quelle ${name} antwortet, aber ihre Datenbank ist dort nicht mehr zu finden: Ihre überwachten Tabellen konnten nicht gelesen werden.`,
        es: `La fuente ${name} responde, pero su base de datos ya no está allí: no se han podido leer sus tablas vigiladas.`,
        pt: `A fonte ${name} responde, mas a base de dados já não está lá: as tabelas vigiadas não puderam ser lidas.`,
      });
    case "tables":
      return phrase(locale, {
        en: `Watched tables of the source ${name} could not be read: the source's page says why for each.`,
        fr: `Des tables surveillées de la source ${name} n’ont pas pu être lues\u00a0: la page de la source dit pourquoi pour chacune.`,
        de: `Überwachte Tabellen der Quelle ${name} konnten nicht gelesen werden: Die Seite der Quelle nennt für jede den Grund.`,
        es: `No se han podido leer tablas vigiladas de la fuente ${name}: la página de la fuente dice el motivo de cada una.`,
        pt: `Não foi possível ler tabelas vigiadas da fonte ${name}: a página da fonte diz o motivo de cada uma.`,
      });
  }
}

function alertLine(clock: Clock, alert: MailedAlert): string {
  const { locale } = clock;
  const { detail } = alert;
  const when = (value: unknown) =>
    typeof value === "string" ? moment(clock, new Date(value)) : null;
  const number = (value: unknown) =>
    typeof value === "number" ? numberIn(locale, value) : String(value);
  const hours = number(detail.hours);
  const percent = number(detail.percent);
  const threshold = number(detail.threshold);
  const days = number(detail.days);
  const name = String(detail.name);
  const count = number(detail.count);
  switch (alert.kind) {
    case "backup_late": {
      const last = when(detail.lastGoodAt);
      return phrase(locale, {
        en: `No backup has succeeded for more than ${hours} hours. The last that did: ${last ?? "none"}.`,
        fr: `Aucune sauvegarde n’a réussi depuis plus de ${hours} heures. La dernière réussie\u00a0: ${last ?? "aucune"}.`,
        de: `Seit mehr als ${hours} Stunden ist keine Sicherung gelungen. Letzte gelungene Sicherung: ${last ?? "keine"}.`,
        es: `Hace más de ${hours} horas que no se completa ninguna copia de seguridad. Última completada: ${last ?? "ninguna"}.`,
        pt: `Há mais de ${hours} horas que nenhuma cópia de segurança é concluída. Última concluída: ${last ?? "nenhuma"}.`,
      });
    }
    case "backup_failed": {
      const failed = when(detail.failedAt) ?? "";
      return phrase(locale, {
        en: `The last backup failed, on ${failed}.`,
        fr: `La dernière sauvegarde a échoué, le ${failed}.`,
        de: `Die letzte Sicherung ist am ${failed} fehlgeschlagen.`,
        es: `La última copia de seguridad falló el ${failed}.`,
        pt: `A última cópia de segurança falhou em ${failed}.`,
      });
    }
    case "storage_full":
      return phrase(locale, {
        en: `The volume the files are on is ${percent}% full (alert at ${threshold}%).`,
        fr: `Le volume où sont les fichiers est plein à ${percent}\u00a0% (alerte à ${threshold}\u00a0%).`,
        de: `Der Datenträger der Dateien ist zu ${percent} % voll (Alarm bei ${threshold} %).`,
        es: `El volumen de los archivos está lleno al ${percent} % (alerta al ${threshold} %).`,
        pt: `O volume dos ficheiros está ${percent} % cheio (alerta a ${threshold} %).`,
      });
    case "certificate_expiring": {
      const expires = when(detail.expiresAt) ?? "";
      const one = typeof detail.days === "number" && oneIn(locale, detail.days);
      return phrase(locale, {
        en: `The instance's certificate expires in ${days} ${one ? "day" : "days"}, on ${expires}.`,
        fr: `Le certificat de l’instance expire dans ${days} ${one ? "jour" : "jours"}, le ${expires}.`,
        de: `Das Zertifikat der Instanz läuft in ${days} ${one ? "Tag" : "Tagen"} ab, am ${expires}.`,
        es: `El certificado de la instancia caduca en ${days} ${one ? "día" : "días"}, el ${expires}.`,
        pt: `O certificado da instância expira dentro de ${days} ${one ? "dia" : "dias"}, em ${expires}.`,
      });
    }
    case "source_unreachable":
      return sourceLine(locale, name, sourceTrouble(detail.code));
    case "failures":
      return phrase(locale, {
        en: `${count} jobs, deliveries, and automation runs failed in 24 hours (alert at ${threshold}).`,
        fr: `${count} tâches, envois et exécutions d’automatisations ont échoué en 24 heures (alerte à ${threshold}).`,
        de: `${count} Aufträge, Zustellungen und Automatisierungsläufe sind in 24 Stunden fehlgeschlagen (Alarm bei ${threshold}).`,
        es: `${count} tareas, envíos y ejecuciones de automatizaciones han fallado en 24 horas (alerta en ${threshold}).`,
        pt: `${count} tarefas, envios e execuções de automatizações falharam em 24 horas (alerta a ${threshold}).`,
      });
    case "indexes_waiting": {
      const one = detail.count === 1;
      const command = "tableurdb database indexes";
      const compose = "docker compose run --rm indexes";
      const run = phrase(locale, {
        en: `Run ${command} as that role (under Compose: ${compose}).`,
        fr: `Lancez ${command} avec ce rôle (sous Compose\u00a0: ${compose}).`,
        de: `Führen Sie ${command} mit dieser Rolle aus (unter Compose: ${compose}).`,
        es: `Ejecute ${command} con ese rol (con Compose: ${compose}).`,
        pt: `Execute ${command} com esse papel (sob o Compose: ${compose}).`,
      });
      return one
        ? phrase(locale, {
            en: `One index of a sorted view waits for the tables' owner: until then, that view of a large table is sorted without it. ${run}`,
            fr: `Un index de vue triée attend le rôle propriétaire des tables\u00a0: jusque-là, cette vue d’une grande table est triée sans lui. ${run}`,
            de: `Ein Index einer sortierten Ansicht wartet auf den Eigentümer der Tabellen: Bis dahin wird diese Ansicht einer großen Tabelle ohne ihn sortiert. ${run}`,
            es: `Un índice de una vista ordenada espera al propietario de las tablas: hasta entonces, esa vista de una tabla grande se ordena sin él. ${run}`,
            pt: `Um índice de uma vista ordenada espera pelo proprietário das tabelas: até lá, essa vista de uma tabela grande é ordenada sem ele. ${run}`,
          })
        : phrase(locale, {
            en: `${count} indexes of sorted views wait for the tables' owner: until then, those views of large tables are sorted without them. ${run}`,
            fr: `${count} index de vues triées attendent le rôle propriétaire des tables\u00a0: jusque-là, ces vues de grandes tables sont triées sans eux. ${run}`,
            de: `${count} Indizes sortierter Ansichten warten auf den Eigentümer der Tabellen: Bis dahin werden diese Ansichten großer Tabellen ohne sie sortiert. ${run}`,
            es: `${count} índices de vistas ordenadas esperan al propietario de las tablas: hasta entonces, esas vistas de tablas grandes se ordenan sin ellos. ${run}`,
            pt: `${count} índices de vistas ordenadas esperam pelo proprietário das tabelas: até lá, essas vistas de tabelas grandes são ordenadas sem eles. ${run}`,
          });
    }
  }
}

const ALERT_TITLES: Record<AlertKind, Record<MailLocale, string>> = {
  backup_late: {
    en: "the backup is late",
    fr: "la sauvegarde est en retard",
    de: "die Sicherung ist verspätet",
    es: "la copia de seguridad llega tarde",
    pt: "a cópia de segurança está atrasada",
  },
  backup_failed: {
    en: "the last backup failed",
    fr: "la dernière sauvegarde a échoué",
    de: "die letzte Sicherung ist fehlgeschlagen",
    es: "la última copia de seguridad ha fallado",
    pt: "a última cópia de segurança falhou",
  },
  storage_full: {
    en: "file storage is nearly full",
    fr: "le stockage des fichiers est presque plein",
    de: "der Dateispeicher ist fast voll",
    es: "el almacenamiento de archivos está casi lleno",
    pt: "o armazenamento de ficheiros está quase cheio",
  },
  certificate_expiring: {
    en: "the certificate is close to expiry",
    fr: "le certificat expire bientôt",
    de: "das Zertifikat läuft bald ab",
    es: "el certificado está próximo a caducar",
    pt: "o certificado está perto de expirar",
  },
  source_unreachable: {
    en: "a source cannot be read",
    fr: "une source ne peut pas être lue",
    de: "eine Quelle kann nicht gelesen werden",
    es: "no se puede leer una fuente",
    pt: "não é possível ler uma fonte",
  },
  failures: {
    en: "failures are piling up",
    fr: "les échecs s’accumulent",
    de: "die Fehler häufen sich",
    es: "los fallos se acumulan",
    pt: "as falhas acumulam-se",
  },
  indexes_waiting: {
    en: "indexes wait for the tables' owner",
    fr: "des index attendent le propriétaire des tables",
    de: "Indizes warten auf den Eigentümer der Tabellen",
    es: "hay índices que esperan al propietario de las tablas",
    pt: "há índices à espera do proprietário das tabelas",
  },
};

export function alertMailSubject(
  voice: MailVoice,
  alerts: readonly MailedAlert[],
): string {
  const first = alerts[0];
  if (alerts.length === 1 && first) {
    return `${voice.name}${subjectSeparator(voice.locale)}${ALERT_TITLES[first.kind][voice.locale]}`;
  }
  const open = phrase(voice.locale, {
    en: `${numberIn(voice.locale, alerts.length)} alerts are open`,
    fr: `${numberIn(voice.locale, alerts.length)} alertes sont ouvertes`,
    de: `${numberIn(voice.locale, alerts.length)} Alarme sind offen`,
    es: `${numberIn(voice.locale, alerts.length)} alertas están abiertas`,
    pt: `${numberIn(voice.locale, alerts.length)} alertas estão abertos`,
  });
  return `${voice.name}${subjectSeparator(voice.locale)}${open}`;
}

export function alertMailBody(
  voice: MailVoice,
  alerts: readonly MailedAlert[],
  healthUrl: string,
): string {
  const lines = alerts.map((alert) => `- ${alertLine(voice, alert)}`);
  const close = phrase(voice.locale, {
    en: "An alert closes by itself once its cause is gone. While it stays open, you are told once a day at most. Thresholds are set in Administration > Instance > Health.",
    fr: "Une alerte se ferme d’elle-même quand sa cause a disparu. Tant qu’elle reste ouverte, vous êtes prévenu une fois par jour au plus. Les seuils se règlent dans Administration > Instance > Santé.",
    de: "Ein Alarm schließt sich von selbst, wenn seine Ursache weg ist. Solange er offen bleibt, werden Sie höchstens einmal am Tag benachrichtigt. Die Schwellen stehen in Administration > Instanz > Zustand.",
    es: "Una alerta se cierra sola cuando su causa desaparece. Mientras sigue abierta, se le avisa como mucho una vez al día. Los umbrales se ajustan en Administración > Instancia > Salud.",
    pt: "Um alerta fecha-se sozinho quando a causa desaparece. Enquanto fica aberto, é avisado no máximo uma vez por dia. Os limiares ajustam-se em Administração > Instância > Saúde.",
  });
  return `${lines.join("\n")}\n\n${close}\n\n${healthUrl}`;
}

/** What administrators are told when an account locks (ADR 0044). */
export type LockAlert =
  | {
      many: false;
      name: string;
      email: string;
      failures: number;
      until: Date | null;
    }
  | { many: true };

export function lockAlertSubject(voice: MailVoice, alert: LockAlert): string {
  const subject = alert.many
    ? phrase(voice.locale, {
        en: "many accounts are locking",
        fr: "de nombreux comptes se verrouillent",
        de: "viele Konten werden gesperrt",
        es: "muchas cuentas se están bloqueando",
        pt: "muitas contas estão a ser bloqueadas",
      })
    : phrase(voice.locale, {
        en: `${alert.name}'s account is locked`,
        fr: `le compte de ${alert.name} est verrouillé`,
        de: `das Konto von ${alert.name} ist gesperrt`,
        es: `la cuenta de ${alert.name} está bloqueada`,
        pt: `a conta de ${alert.name} está bloqueada`,
      });
  return `${voice.name}${subjectSeparator(voice.locale)}${subject}`;
}

export function lockAlertBody(
  voice: MailVoice,
  alert: LockAlert,
  adminUrl: string,
): string {
  if (alert.many) {
    return phrase(voice.locale, {
      en: `More than 10 accounts locked within an hour: someone may be trying passwords at scale. You will get no more alerts per account for this hour; the sign-in trail keeps them all.\n\n${adminUrl}`,
      fr: `Plus de 10 comptes se sont verrouillés en une heure\u00a0: quelqu’un essaie peut-être des mots de passe en masse. Vous ne recevrez plus d’alerte par compte pendant cette heure\u00a0; le journal des connexions les garde toutes.\n\n${adminUrl}`,
      de: `Mehr als 10 Konten wurden innerhalb einer Stunde gesperrt: Möglicherweise probiert jemand in großem Umfang Passwörter aus. Sie erhalten in dieser Stunde keine weiteren Alarme je Konto; im Anmeldeprotokoll stehen sie alle.\n\n${adminUrl}`,
      es: `Más de 10 cuentas se han bloqueado en una hora: puede que alguien esté probando contraseñas a gran escala. No recibirá más alertas por cuenta durante esta hora; el registro de inicios de sesión las conserva todas.\n\n${adminUrl}`,
      pt: `Mais de 10 contas foram bloqueadas numa hora: alguém pode estar a tentar palavras-passe em massa. Não receberá mais alertas por conta durante esta hora; o registo de inícios de sessão guarda-os todos.\n\n${adminUrl}`,
    });
  }
  const until = alert.until ? moment(voice, alert.until) : null;
  const failures = numberIn(voice.locale, alert.failures);
  const lockedUntil = until
    ? phrase(voice.locale, {
        en: `until ${until}`,
        fr: `jusqu’au ${until}`,
        de: `bis zum ${until}`,
        es: `hasta el ${until}`,
        pt: `até ${until}`,
      })
    : phrase(voice.locale, {
        en: "until an administrator unlocks it",
        fr: "jusqu’à ce qu’un administrateur le déverrouille",
        de: "bis ein Administrator es entsperrt",
        es: "hasta que un administrador la desbloquee",
        pt: "até um administrador a desbloquear",
      });
  return phrase(voice.locale, {
    en: `${alert.name}'s account (${alert.email}) is locked after ${failures} failed attempts, ${lockedUntil}.\n\nIf the person asks, unlock it from Administration > People > Accounts. Otherwise, someone may be trying their password.\n\n${adminUrl}`,
    fr: `Le compte de ${alert.name} (${alert.email}) est verrouillé après ${failures} essais manqués, ${lockedUntil}.\n\nSi la personne vous le demande, déverrouillez-le depuis Administration > Personnes > Comptes. Sinon, quelqu’un essaie peut-être son mot de passe.\n\n${adminUrl}`,
    de: `Das Konto von ${alert.name} (${alert.email}) ist nach ${failures} fehlgeschlagenen Versuchen gesperrt, ${lockedUntil}.\n\nWenn die Person Sie bittet, entsperren Sie es unter Administration > Personen > Konten. Andernfalls versucht möglicherweise jemand, das Passwort zu erraten.\n\n${adminUrl}`,
    es: `La cuenta de ${alert.name} (${alert.email}) está bloqueada tras ${failures} intentos fallidos, ${lockedUntil}.\n\nSi la persona se lo pide, desbloquéela desde Administración > Personas > Cuentas. Si no, puede que alguien esté probando su contraseña.\n\n${adminUrl}`,
    pt: `A conta de ${alert.name} (${alert.email}) está bloqueada após ${failures} tentativas falhadas, ${lockedUntil}.\n\nSe a pessoa lho pedir, desbloqueie-a em Administração > Pessoas > Contas. Caso contrário, alguém pode estar a tentar a palavra-passe.\n\n${adminUrl}`,
  });
}

export function resetMailSubject(voice: MailVoice): string {
  return `${voice.name}${subjectSeparator(voice.locale)}${phrase(voice.locale, {
    en: "set a new password",
    fr: "choisir un nouveau mot de passe",
    de: "ein neues Passwort wählen",
    es: "elegir una nueva contraseña",
    pt: "escolher uma nova palavra-passe",
  })}`;
}

export function resetMailBody(
  voice: MailVoice,
  input: { link: string; expiresAt: Date; byAdmin: boolean },
): string {
  const until = moment(voice, input.expiresAt);
  const who = input.byAdmin
    ? phrase(voice.locale, {
        en: `An administrator sent you a link to set a new ${voice.name} password.`,
        fr: `Un administrateur vous envoie un lien pour choisir un nouveau mot de passe ${voice.name}.`,
        de: `Ein Administrator hat Ihnen einen Link gesendet, um ein neues Passwort für ${voice.name} zu wählen.`,
        es: `Un administrador le ha enviado un enlace para elegir una nueva contraseña de ${voice.name}.`,
        pt: `Um administrador enviou-lhe um link para escolher uma nova palavra-passe de ${voice.name}.`,
      })
    : phrase(voice.locale, {
        en: `You asked to set a new ${voice.name} password.`,
        fr: `Vous avez demandé à choisir un nouveau mot de passe ${voice.name}.`,
        de: `Sie haben darum gebeten, ein neues Passwort für ${voice.name} zu wählen.`,
        es: `Ha pedido elegir una nueva contraseña de ${voice.name}.`,
        pt: `Pediu para escolher uma nova palavra-passe de ${voice.name}.`,
      });
  const rest = phrase(voice.locale, {
    en: `The link works once, until ${until}. Your second factors stay as they are.\n\nIf you did not ask for it, ignore this email: your password does not change.`,
    fr: `Le lien sert une fois, jusqu’au ${until}. Vos seconds facteurs restent en place.\n\nSi vous n’avez rien demandé, ignorez ce message\u00a0: votre mot de passe ne change pas.`,
    de: `Der Link funktioniert einmal, bis zum ${until}. Ihre zweiten Faktoren bleiben unverändert.\n\nWenn Sie nichts angefordert haben, ignorieren Sie diese Nachricht: Ihr Passwort ändert sich nicht.`,
    es: `El enlace funciona una sola vez, hasta el ${until}. Sus segundos factores no cambian.\n\nSi no lo ha pedido, ignore este mensaje: su contraseña no cambia.`,
    pt: `O link funciona uma só vez, até ${until}. Os segundos fatores não mudam.\n\nSe não pediu nada, ignore esta mensagem: a palavra-passe não muda.`,
  });
  return `${who}\n\n${input.link}\n\n${rest}`;
}

/** The link that proves the address of a sign-up (ADR 0058). */
export function signupMailSubject(voice: MailVoice): string {
  return `${voice.name}${subjectSeparator(voice.locale)}${phrase(voice.locale, {
    en: "confirm your address",
    fr: "confirmer votre adresse",
    de: "bestätigen Sie Ihre Adresse",
    es: "confirme su dirección",
    pt: "confirme o seu endereço",
  })}`;
}

export function signupMailBody(
  voice: MailVoice,
  input: { link: string; expiresAt: Date },
): string {
  const until = moment(voice, input.expiresAt);
  return phrase(voice.locale, {
    en: `To create your ${voice.name} account, open this link and enter the password you chose when signing up:\n\n${input.link}\n\nThe link works until ${until}.\n\nIf you did not ask for it, ignore this email: no account is created. To create an account with this address all the same, open the link and choose a password there.`,
    fr: `Pour créer votre compte ${voice.name}, ouvrez ce lien et saisissez le mot de passe choisi à l’inscription\u00a0:\n\n${input.link}\n\nLe lien sert jusqu’au ${until}.\n\nSi vous n’avez rien demandé, ignorez ce message\u00a0: aucun compte n’est créé. Pour créer quand même un compte avec cette adresse, ouvrez le lien et choisissez-y un mot de passe.`,
    de: `Um Ihr Konto bei ${voice.name} zu erstellen, öffnen Sie diesen Link und geben Sie das bei der Registrierung gewählte Passwort ein:\n\n${input.link}\n\nDer Link funktioniert bis zum ${until}.\n\nWenn Sie nichts angefordert haben, ignorieren Sie diese Nachricht: Es wird kein Konto erstellt. Um dennoch ein Konto mit dieser Adresse zu erstellen, öffnen Sie den Link und wählen Sie dort ein Passwort.`,
    es: `Para crear su cuenta de ${voice.name}, abra este enlace e introduzca la contraseña elegida al crear la cuenta:\n\n${input.link}\n\nEl enlace funciona hasta el ${until}.\n\nSi no lo ha pedido, ignore este mensaje: no se crea ninguna cuenta. Para crear una cuenta con esta dirección de todos modos, abra el enlace y elija allí una contraseña.`,
    pt: `Para criar a sua conta em ${voice.name}, abra este link e introduza a palavra-passe escolhida ao criar a conta:\n\n${input.link}\n\nO link funciona até ${until}.\n\nSe não pediu nada, ignore esta mensagem: não é criada nenhuma conta. Para criar mesmo assim uma conta com este endereço, abra o link e escolha lá uma palavra-passe.`,
  });
}

/**
 * A sign-up for an address that has an account already: the person learns
 * it here, never on the page, which answers the same for every address.
 */
export function accountExistsMailSubject(voice: MailVoice): string {
  return `${voice.name}${subjectSeparator(voice.locale)}${phrase(voice.locale, {
    en: "you already have an account",
    fr: "vous avez déjà un compte",
    de: "Sie haben bereits ein Konto",
    es: "ya tiene una cuenta",
    pt: "já tem uma conta",
  })}`;
}

export function accountExistsMailBody(
  voice: MailVoice,
  input: { loginUrl: string },
): string {
  return phrase(voice.locale, {
    en: `Someone tried to create an account on ${voice.name} with this address, which already has one. Nothing changed.\n\nTo sign in, or to set a new password if you forgot it:\n\n${input.loginUrl}\n\nIf you did not ask for it, ignore this email.`,
    fr: `Quelqu’un a voulu créer un compte ${voice.name} avec cette adresse, qui en a déjà un. Rien n’a changé.\n\nPour vous connecter, ou choisir un nouveau mot de passe si vous l’avez oublié\u00a0:\n\n${input.loginUrl}\n\nSi vous n’avez rien demandé, ignorez ce message.`,
    de: `Jemand wollte ein Konto bei ${voice.name} mit dieser Adresse erstellen, die bereits eines hat. Nichts hat sich geändert.\n\nZum Anmelden, oder um ein neues Passwort zu wählen, wenn Sie es vergessen haben:\n\n${input.loginUrl}\n\nWenn Sie nichts angefordert haben, ignorieren Sie diese Nachricht.`,
    es: `Alguien ha intentado crear una cuenta de ${voice.name} con esta dirección, que ya tiene una. Nada ha cambiado.\n\nPara iniciar sesión, o elegir una nueva contraseña si la ha olvidado:\n\n${input.loginUrl}\n\nSi no lo ha pedido, ignore este mensaje.`,
    pt: `Alguém tentou criar uma conta em ${voice.name} com este endereço, que já tem uma. Nada mudou.\n\nPara iniciar sessão, ou escolher uma nova palavra-passe se a esqueceu:\n\n${input.loginUrl}\n\nSe não pediu nada, ignore esta mensagem.`,
  });
}

/** What a mailed code says of itself: it serves once, until then. */
function codeUse(clock: Clock, expiresAt: Date): string {
  const until = moment(clock, expiresAt);
  return phrase(clock.locale, {
    en: `It works once, until ${until}. Give it to no one.`,
    fr: `Il sert une fois, jusqu’au ${until}. Ne le donnez à personne.`,
    de: `Er gilt einmal, bis zum ${until}. Geben Sie ihn an niemanden weiter.`,
    es: `Sirve una sola vez, hasta el ${until}. No se lo dé a nadie.`,
    pt: `Serve uma só vez, até ${until}. Não o dê a ninguém.`,
  });
}

/**
 * A second factor's code (ADR 0085), asked for at a sign-in or to choose
 * the factor. The code stands alone on its line, and the mail holds no
 * link. A code asked for at a sign-in came after the right password: the
 * mail says what that means for whoever did not ask.
 */
export function emailOtpMailSubject(
  voice: MailVoice,
  purpose: "enroll" | "login",
): string {
  const subject =
    purpose === "login"
      ? phrase(voice.locale, {
          en: "your sign-in code",
          fr: "votre code de connexion",
          de: "Ihr Anmeldecode",
          es: "su código de inicio de sesión",
          pt: "o seu código de início de sessão",
        })
      : phrase(voice.locale, {
          en: "your confirmation code",
          fr: "votre code de confirmation",
          de: "Ihr Bestätigungscode",
          es: "su código de confirmación",
          pt: "o seu código de confirmação",
        });
  return `${voice.name}${subjectSeparator(voice.locale)}${subject}`;
}

export function emailOtpMailBody(
  voice: MailVoice,
  input: { code: string; expiresAt: Date; purpose: "enroll" | "login" },
): string {
  const use = codeUse(voice, input.expiresAt);
  return input.purpose === "login"
    ? phrase(voice.locale, {
        en: `Someone is signing in to ${voice.name} with your password, and asked for this code:\n\n${input.code}\n\n${use}\n\nIf it is not you, someone else knows your password: change it.`,
        fr: `Quelqu’un se connecte à ${voice.name} avec votre mot de passe et a demandé ce code\u00a0:\n\n${input.code}\n\n${use}\n\nSi ce n’est pas vous, votre mot de passe est connu de quelqu’un d’autre\u00a0: changez-le.`,
        de: `Jemand meldet sich bei ${voice.name} mit Ihrem Passwort an und hat diesen Code angefordert:\n\n${input.code}\n\n${use}\n\nWenn Sie das nicht sind, kennt eine andere Person Ihr Passwort: Ändern Sie es.`,
        es: `Alguien está iniciando sesión en ${voice.name} con su contraseña y ha pedido este código:\n\n${input.code}\n\n${use}\n\nSi no es usted, otra persona conoce su contraseña: cámbiela.`,
        pt: `Alguém está a iniciar sessão em ${voice.name} com a sua palavra-passe e pediu este código:\n\n${input.code}\n\n${use}\n\nSe não for o próprio, outra pessoa conhece a palavra-passe: altere-a.`,
      })
    : phrase(voice.locale, {
        en: `This code confirms your address as the second factor of your ${voice.name} account:\n\n${input.code}\n\n${use}\n\nIf you did not ask for it, ignore this email: nothing changes.`,
        fr: `Ce code confirme votre adresse comme second facteur de votre compte ${voice.name}\u00a0:\n\n${input.code}\n\n${use}\n\nSi vous n’avez rien demandé, ignorez ce message\u00a0: rien ne change.`,
        de: `Dieser Code bestätigt Ihre Adresse als zweiten Faktor Ihres Kontos bei ${voice.name}:\n\n${input.code}\n\n${use}\n\nWenn Sie nichts angefordert haben, ignorieren Sie diese Nachricht: Nichts ändert sich.`,
        es: `Este código confirma su dirección como segundo factor de su cuenta de ${voice.name}:\n\n${input.code}\n\n${use}\n\nSi no lo ha pedido, ignore este mensaje: nada cambia.`,
        pt: `Este código confirma o seu endereço como segundo fator da sua conta em ${voice.name}:\n\n${input.code}\n\n${use}\n\nSe não pediu nada, ignore esta mensagem: nada muda.`,
      });
}

/**
 * The code that proves the address an account moves to (ADR 0270). Whoever
 * reads it may be a stranger to the account: it names nobody.
 */
export function addressCodeMailBody(
  voice: MailVoice,
  input: { code: string; expiresAt: Date },
): string {
  const use = codeUse(voice, input.expiresAt);
  return phrase(voice.locale, {
    en: `This code makes this address the one of your ${voice.name} account:\n\n${input.code}\n\n${use}\n\nIf you did not ask for it, ignore this email: nothing changes.`,
    fr: `Ce code fait de cette adresse celle de votre compte ${voice.name}\u00a0:\n\n${input.code}\n\n${use}\n\nSi vous n’avez rien demandé, ignorez ce message\u00a0: rien ne change.`,
    de: `Dieser Code macht diese Adresse zu der Ihres Kontos bei ${voice.name}:\n\n${input.code}\n\n${use}\n\nWenn Sie nichts angefordert haben, ignorieren Sie diese Nachricht: Nichts ändert sich.`,
    es: `Este código convierte esta dirección en la de su cuenta de ${voice.name}:\n\n${input.code}\n\n${use}\n\nSi no lo ha pedido, ignore este mensaje: nada cambia.`,
    pt: `Este código faz deste endereço o da sua conta em ${voice.name}:\n\n${input.code}\n\n${use}\n\nSe não pediu nada, ignore esta mensagem: nada muda.`,
  });
}

/**
 * The same request for an address that has an account: it holds no code, and
 * says so to its holder alone. The page that asked was told nothing of it.
 */
export function addressTakenMailBody(
  voice: MailVoice,
  input: { loginUrl: string },
): string {
  return phrase(voice.locale, {
    en: `Someone asked to move an account of ${voice.name} to this address, which already has one. Nothing changed.\n\nIf it was you, sign in with this address, then change it or delete that account: the address is then free for the other.\n\n${input.loginUrl}\n\nIf you did not ask for it, ignore this email.`,
    fr: `Quelqu’un a voulu donner cette adresse à un compte ${voice.name}, alors qu’elle en a déjà un. Rien n’a changé.\n\nSi c’est vous, connectez-vous avec cette adresse, puis changez-la ou supprimez ce compte\u00a0: elle sera libre pour l’autre.\n\n${input.loginUrl}\n\nSi vous n’avez rien demandé, ignorez ce message.`,
    de: `Jemand wollte ein Konto bei ${voice.name} auf diese Adresse umstellen, die bereits eines hat. Nichts hat sich geändert.\n\nWenn Sie das waren, melden Sie sich mit dieser Adresse an und ändern Sie sie, oder löschen Sie dieses Konto: Die Adresse ist dann für das andere frei.\n\n${input.loginUrl}\n\nWenn Sie nichts angefordert haben, ignorieren Sie diese Nachricht.`,
    es: `Alguien ha querido dar esta dirección a una cuenta de ${voice.name}, pero ya tiene una. Nada ha cambiado.\n\nSi ha sido usted, inicie sesión con esta dirección y cámbiela, o elimine esa cuenta: quedará libre para la otra.\n\n${input.loginUrl}\n\nSi no lo ha pedido, ignore este mensaje.`,
    pt: `Alguém quis dar este endereço a uma conta em ${voice.name}, mas já tem uma. Nada mudou.\n\nSe foi o próprio, inicie sessão com este endereço e altere-o, ou elimine essa conta: ficará livre para a outra.\n\n${input.loginUrl}\n\nSe não pediu nada, ignore esta mensagem.`,
  });
}

/** An account an administrator created (ROADMAP #67): the first password. */
export function welcomeMailSubject(voice: MailVoice): string {
  return `${voice.name}${subjectSeparator(voice.locale)}${phrase(voice.locale, {
    en: "your account is ready",
    fr: "votre compte vous attend",
    de: "Ihr Konto ist bereit",
    es: "su cuenta está lista",
    pt: "a sua conta está pronta",
  })}`;
}

export function welcomeMailBody(
  voice: MailVoice,
  input: { creatorName: string; link: string; expiresAt: Date },
): string {
  const until = moment(voice, input.expiresAt);
  return phrase(voice.locale, {
    en: `${input.creatorName} created an account for you on ${voice.name}. Choose your password with this link:\n\n${input.link}\n\nThe link works once, until ${until}. After that, ask an administrator for a new one, or ask for one from the sign-in page.`,
    fr: `${input.creatorName} vous a créé un compte ${voice.name}. Choisissez votre mot de passe avec ce lien\u00a0:\n\n${input.link}\n\nLe lien sert une fois, jusqu’au ${until}. Passé ce délai, demandez-en un nouveau à un administrateur, ou depuis la page de connexion.`,
    de: `${input.creatorName} hat ein Konto bei ${voice.name} für Sie erstellt. Wählen Sie Ihr Passwort über diesen Link:\n\n${input.link}\n\nDer Link funktioniert einmal, bis zum ${until}. Danach bitten Sie einen Administrator um einen neuen oder fordern Sie auf der Anmeldeseite einen an.`,
    es: `${input.creatorName} le ha creado una cuenta de ${voice.name}. Elija su contraseña con este enlace:\n\n${input.link}\n\nEl enlace funciona una sola vez, hasta el ${until}. Después, pida uno nuevo a un administrador o desde la página de inicio de sesión.`,
    pt: `${input.creatorName} criou-lhe uma conta em ${voice.name}. Escolha a palavra-passe com este link:\n\n${input.link}\n\nO link funciona uma só vez, até ${until}. Depois disso, peça um novo a um administrador ou na página de início de sessão.`,
  });
}
