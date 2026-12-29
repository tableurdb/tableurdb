import { AppError } from "./errors";

/**
 * The address of an account a program acts as (ADR 0269). Every account has
 * one, by which it is named and given a role; a program's reaches no mailbox:
 * `.invalid` is kept for names that lead nowhere (RFC 2606).
 */
const PROGRAM_DOMAIN = "programs.invalid";

/** Its name in letters an address takes, then what tells it from another. */
const NAME_IN_ADDRESS = 40;

/** The address of a program called `name`; `mark` is its own. */
export function programAddress(name: string, mark: string): string {
  const plain = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "");
  const letters = (plain.match(/[a-z0-9]+/g) ?? [])
    .join("-")
    .slice(0, NAME_IN_ADDRESS)
    .replace(/-$/, "");
  return `${letters || "program"}-${mark}@${PROGRAM_DOMAIN}`;
}

/**
 * Refuses a person an address of the programs' domain: no mail would reach
 * them, and whoever gives a role by it takes them for one.
 */
export function assertPersonAddress(address: string): void {
  if (isProgramAddress(address)) throw new AppError("program_account");
}

/** Whether an address is a program's: no mail goes there. */
export function isProgramAddress(address: string): boolean {
  return address.trim().toLowerCase().endsWith(`@${PROGRAM_DOMAIN}`);
}
