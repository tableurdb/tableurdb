/** Under the header of a client's table that is held without a key. */
import { useSession } from "../../lib/session";
import { RefreshFields } from "../admin/refresh-fields";
import { useKeyHeldText, type KeyHeld } from "./key-held-text";

export function KeyHeldNote(props: { tableId: string; held: KeyHeld | null }) {
  const session = useSession();
  const text = useKeyHeldText();
  if (!props.held) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 border-b border-warning/40 bg-warning/10 px-4 py-1.5 text-xs text-foreground"
    >
      <p className="min-w-0 flex-1 basis-60">{text(props.held)}</p>
      {session.data?.isAdmin ? <RefreshFields tableId={props.tableId} /> : null}
    </div>
  );
}
