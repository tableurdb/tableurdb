import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { EmptyState, notebookFrame } from "./notebook-page";

const WAY_OUT =
  "text-sm text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

/**
 * What a page says of a base or a table the reader's catalog does not
 * hold, or of a workspace they are not in: gone, or never theirs. It
 * offers a way out, which the navigation gives too but a phone folds away:
 * the base, for a table of a base still theirs (`baseId`), or else the
 * home page.
 */
export function NotShared(props: {
  table?: boolean;
  workspace?: boolean;
  baseId?: string;
}) {
  const { t } = useLingui();
  const said = props.workspace
    ? {
        title: t`This workspace is not available.`,
        description: t`This workspace does not exist, or you are not in it.`,
      }
    : props.table
      ? {
          title: t`This table is not available.`,
          description: t`This table does not exist or is not shared with you.`,
        }
      : {
          title: t`This base is not available.`,
          description: t`This base does not exist or is not shared with you.`,
        };
  return (
    <div className="flex-1 overflow-y-auto">
      <div className={notebookFrame()}>
        <EmptyState
          title={said.title}
          description={said.description}
          action={
            props.baseId ? (
              <Link
                to="/b/$baseId"
                params={{ baseId: props.baseId }}
                className={WAY_OUT}
              >
                {t`Open the base`}
              </Link>
            ) : (
              <Link to="/" className={WAY_OUT}>
                {t`Back to home`}
              </Link>
            )
          }
        />
      </div>
    </div>
  );
}
