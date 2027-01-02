/** Runs a command that is given to copy in a real shell. */
import { execFileSync } from "node:child_process";

/**
 * The arguments `command` hands its program, as the shell read them: `curl`,
 * `claude` and `program` tell theirs and call nothing. A command that does
 * not parse throws, and so does one that runs `ran`.
 */
export function argumentsOf(
  command: string,
  variables: Record<string, string> = {},
): string[] {
  const script = [
    `program() { printf '%s\\0' "$@"; }`,
    `curl() { program "$@"; }`,
    `claude() { program "$@"; }`,
    "ran() { kill $$; }",
    command,
  ].join("\n");
  const told = execFileSync("/bin/sh", ["-eu", "-c", script], {
    env: { PATH: process.env.PATH, ...variables },
    encoding: "utf8",
  });
  return told.split("\0").slice(0, -1);
}
