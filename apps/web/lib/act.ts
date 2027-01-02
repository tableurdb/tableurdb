import { toast } from "sonner";
import { useErrorText } from "./errors";
import { reportFailure } from "./report-failure";
import { useSubmitGuard } from "./submit-guard";

/**
 * Runs one action through `guard`, which drops it while another is under
 * way; then `after`, what the page reads again. A refusal, of the action
 * or of the reading, goes to `say`, and the page is read again all the same:
 * it often comes of showing what is no longer so. Whether it all went
 * through.
 */
export async function actOnce(
  guard: (send: () => Promise<unknown>) => Promise<void>,
  action: () => Promise<unknown>,
  after: (() => Promise<unknown>) | undefined,
  say: (cause: unknown) => void,
): Promise<boolean> {
  let done = false;
  await guard(async () => {
    try {
      await action();
      await after?.();
      done = true;
    } catch (cause) {
      say(cause);
      // Waited for by nobody: out of reach, it would hold the next click.
      void Promise.allSettled([after?.()]);
    }
  });
  return done;
}

/**
 * Says in a toast what kept an action from going through. What is not the
 * server's answer is told to the instance too, as a page that failed, as a
 * dialog and a settings page tell it: the reporter leaves out by itself a
 * call the server refused or could not be reached for.
 */
export function sayAndReport(
  cause: unknown,
  errorText: (cause: unknown) => string,
  show: (text: string) => unknown = toast.error,
  report: typeof reportFailure = reportFailure,
): void {
  show(errorText(cause));
  report("error", cause);
}

/**
 * A page's actions, one at a time: a click while one is under way is
 * dropped (two clicks on a button that mails sent two mails), what the
 * page shows is read again after each (`after`), and a refusal is said in
 * a toast. `busy` while one runs, for the buttons to say so.
 */
export function useAct(after?: () => Promise<unknown>): {
  busy: boolean;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
} {
  const errorText = useErrorText();
  const { busy, guard } = useSubmitGuard();
  return {
    busy,
    run: (action) =>
      actOnce(guard, action, after, (cause) => {
        sayAndReport(cause, errorText);
      }),
  };
}
