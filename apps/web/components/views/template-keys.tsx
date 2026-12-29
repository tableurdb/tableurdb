/** Names a text may put in, written as it holds them. */
export function TemplateKeys(props: { names: readonly string[] }) {
  return (
    <code className="break-words">
      {props.names.map((name) => `{{${name}}}`).join(" ")}
    </code>
  );
}
