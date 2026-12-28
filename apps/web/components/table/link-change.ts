/** A public link as its list shows it. */
export type LinkShown = {
  id: string;
  protected: boolean;
  expiresAt: string | null;
  /** Past its end: another one opens it again. */
  ended: boolean;
  /** Opens for the people signed in to the instance, and nobody else. */
  signedInOnly: boolean;
  /** Left out where nothing is copied: a form, a whole base. */
  allowCopy?: boolean;
  /** Left out where no site frames it: a whole base. */
  embedOrigins?: string[];
};

/** The addresses typed, apart by spaces, commas, or lines. */
export function parseEmbedSites(text: string): string[] {
  return text.split(/[\s,]+/).filter(Boolean);
}

/** What the form of a link holds when it is sent. */
export type LinkForm = {
  password: string;
  /** Its password is taken off. */
  open: boolean;
  /** `same`, a number of days, or nothing for the longest allowed. */
  days: string;
  allowCopy: boolean;
  sites: string[];
  signedInOnly: boolean;
};

/**
 * What of a link was changed, and nothing else: its author may have changed
 * the rest in another window since this one was opened.
 */
export function linkChange(link: LinkShown, form: LinkForm) {
  const sites = link.embedOrigins;
  return {
    ...(form.open
      ? { password: null }
      : form.password === ""
        ? {}
        : { password: form.password }),
    ...(form.days === "same"
      ? {}
      : { expiresInDays: form.days === "" ? null : Number(form.days) }),
    ...(link.allowCopy === undefined || link.allowCopy === form.allowCopy
      ? {}
      : { allowCopy: form.allowCopy }),
    ...(sites === undefined || sites.join(" ") === form.sites.join(" ")
      ? {}
      : { embedOrigins: form.sites }),
    ...(link.signedInOnly === form.signedInOnly
      ? {}
      : { signedInOnly: form.signedInOnly }),
  };
}
