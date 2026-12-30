/** What a call to an automation's address must prove, and with what secret. */
import { type CallProof } from "@tableurdb/core";
import { Button, Input, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Copy } from "lucide-react";
import { useId, useState } from "react";
import { useCopy } from "../../lib/clipboard";
import { useWhen } from "../../lib/i18n";
import { PartMissing, usePart } from "./automation-part";
import {
  newProofSecret,
  PROOF_NAMES,
  proofOf,
  type ProofSecret,
} from "./call-proof";

function ProofHelp({ proof }: { proof: CallProof }) {
  const { t } = useLingui();
  switch (proof.type) {
    case "signed":
      return (
        <p>
          {t`The call is signed over its id, its time and its body. One sent more than five minutes ago is refused, so that an old call cannot be sent again.`}
        </p>
      );
    case "body_signed":
      return (
        <p>
          {t`The header holds the HMAC-SHA256 of the body, in hexadecimal or in base64, with “sha256=” before it or not.`}
        </p>
      );
    case "header":
      return (
        <p>
          {t`The header holds the secret as you type it here, word before it included, such as “Bearer” or “Basic”.`}
        </p>
      );
  }
}

/** The secret both sides hold: typed, or made here and shown to be copied. */
function SecretField(props: {
  type: CallProof["type"];
  secret: ProofSecret;
  onChange: (secret: ProofSecret) => void;
}) {
  const { t } = useLingui();
  const copy = useCopy();
  const { secret } = props;
  const value = usePart("t", "proofSecret");
  // Made here, it is shown: the other side has yet to be given it.
  const [made, setMade] = useState("");
  const shown = made !== "" && secret.value === made;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1">
        <Input
          type={shown ? "text" : "password"}
          autoComplete="new-password"
          aria-label={t`Secret both sides hold`}
          {...value.props}
          placeholder={secret.kept ? t`Kept: type to replace it` : t`Secret`}
          className="h-8 w-80 max-w-full font-mono text-xs"
          maxLength={4000}
          value={secret.value}
          onChange={(event) =>
            props.onChange({ ...secret, value: event.target.value })
          }
        />
        {shown ? (
          <Button
            size="icon"
            variant="outline"
            aria-label={t`Copy the secret`}
            onClick={() => copy(made, t`Secret copied`)}
          >
            <Copy className="h-4 w-4" aria-hidden />
          </Button>
        ) : (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              const next = newProofSecret(props.type);
              setMade(next);
              props.onChange({ ...secret, value: next });
            }}
          >
            {t`Make a secret`}
          </Button>
        )}
      </div>
      <PartMissing at="t" part="proofSecret" />
      {shown ? (
        <p>
          {t`Copy it now to the program that calls: once saved, it is not shown again.`}
        </p>
      ) : null}
    </>
  );
}

export function CallProofEditor(props: {
  proof: CallProof | undefined;
  secret: ProofSecret;
  /** The names its other secrets have. */
  taken: readonly string[];
  /** When a call was last refused for want of its proof. */
  refusedAt: string | null;
  onChange: (proof: CallProof | undefined) => void;
  onSecret: (secret: ProofSecret) => void;
}) {
  const { t, i18n } = useLingui();
  const when = useWhen();
  const id = useId();
  const { proof } = props;
  const header = usePart("t", "proofHeader");
  return (
    <div className="flex flex-col items-start gap-1 text-xs text-muted-foreground">
      <label htmlFor={id}>{t`What a call proves itself with`}</label>
      <Select
        id={id}
        className="h-8 w-80 max-w-full text-xs text-foreground"
        value={proof?.type ?? ""}
        onChange={(event) => {
          const type = event.target.value as CallProof["type"] | "";
          props.onChange(type ? proofOf(type, proof, props.taken) : undefined);
        }}
      >
        <option value="">{t`Nothing: its address is enough`}</option>
        {(Object.keys(PROOF_NAMES) as Array<CallProof["type"]>).map((type) => (
          <option key={type} value={type}>
            {i18n._(PROOF_NAMES[type])}
          </option>
        ))}
      </Select>
      {proof ? (
        <>
          <ProofHelp proof={proof} />
          {proof.type === "signed" ? null : (
            <>
              <Input
                aria-label={t`Header that holds it`}
                {...header.props}
                className="h-8 w-80 max-w-full font-mono text-xs"
                maxLength={64}
                value={proof.header}
                onChange={(event) =>
                  props.onChange({ ...proof, header: event.target.value })
                }
              />
              <PartMissing at="t" part="proofHeader" />
            </>
          )}
          <SecretField
            key={proof.type}
            type={proof.type}
            secret={props.secret}
            onChange={props.onSecret}
          />
          {props.refusedAt ? (
            <p className="text-warning">
              {t`A call was refused, for want of this proof: ${{ when: when.instant(props.refusedAt) }}. Check that both sides hold the same secret.`}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
