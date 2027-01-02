/**
 * A client database's connection, on a page of its own (ADR 0191): a new
 * source at `/admin/sources/new`, a declared one at its id. It is saved
 * only once a connection succeeds; the password is written, never shown
 * again.
 */
import {
  DEFAULT_SOURCE_PORTS,
  SOURCE_ENGINES,
  sourceDatabaseField,
  type SourceEngine,
  type SourceInput,
} from "@tableurdb/core";
import {
  Button,
  Checkbox,
  cn,
  entityHeading,
  Input,
  Label,
  Loading,
  SkeletonSections,
  Spinner,
  Textarea,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { useNeeds } from "../../lib/form-needs";
import { ENGINE_NAMES } from "../../lib/limits";
import { useSession } from "../../lib/session";
import { TIME_ZONES } from "../../lib/time-zones";
import {
  trpc,
  useTRPC,
  type RouterInputs,
  type RouterOutputs,
} from "../../lib/trpc";
import { SecretWhole } from "../../lib/unheard";
import { ConfirmDialog, SavedMeanwhile, useRefusal } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { LoadFailed } from "../shell/load-failed";
import { useEntityTab } from "./entity-tab";
import { EngineMark } from "./engine-mark";
import { sourceNeeds } from "./source-needs";
import { BackLink } from "../shell/back-link";

type Source = RouterOutputs["admin"]["sources"]["list"][number];
type Change = RouterInputs["admin"]["sources"]["update"];

export function SourcePage(props: { sourceId: string | null }) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const list = useQuery({
    ...api.admin.sources.list.queryOptions(),
    enabled: props.sourceId !== null,
  });
  const named = list.data?.find((item) => item.id === props.sourceId)?.name;
  useEntityTab(props.sourceId === null ? t`Add a source` : named);
  // How many times the form dropped what it held for what is kept.
  const [reads, setReads] = useState(0);
  const toList = () => void navigate({ to: "/admin/sources" });
  const back = <BackLink to="/admin/sources">{t`Sources`}</BackLink>;

  if (props.sourceId !== null && unreadable(list)) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <LoadFailed error={list.error} />
      </div>
    );
  }
  if (props.sourceId !== null && !list.data) {
    return (
      <Loading>
        <SkeletonSections />
      </Loading>
    );
  }
  const source = list.data?.find((item) => item.id === props.sourceId);
  if (props.sourceId !== null && !source) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <p className="text-sm text-muted-foreground">
          {t`This source no longer exists.`}
        </p>
      </div>
    );
  }
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      {back}
      <header className="flex flex-col gap-1">
        <h2 className={entityHeading()}>
          {source ? source.name : t`Add a source`}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t`An account dedicated to TableurDB, never an administrator. The connection uses verified TLS by default.`}
        </p>
      </header>
      <SourceForm
        key={`${source?.id ?? "new"}:${String(reads)}`}
        source={source}
        onTheirs={async () => {
          await list.refetch({ throwOnError: true });
          setReads(reads + 1);
          requestAnimationFrame(() =>
            document.getElementById("source-name")?.focus(),
          );
        }}
        onClose={toList}
        onSaved={() => {
          void queryClient.invalidateQueries({
            queryKey: api.admin.sources.list.queryKey(),
          });
          toList();
        }}
      />
    </div>
  );
}

/**
 * What the form needs of one field, said under it. The form is taller
 * than a window and its buttons are at its end: a sentence drawn above
 * them is out of sight once the keyboard is on the field to fill.
 */
function Wanted(props: { of: string; say: string | null }) {
  if (props.say === null) return null;
  return (
    <p id={`${props.of}-wanted`} role="alert" className="text-xs text-danger">
      {props.say}
    </p>
  );
}

function SourceForm(props: {
  source: Source | undefined;
  /** Reads the one kept now, and opens the form on it. */
  onTheirs: () => Promise<void>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useLingui();
  const refusal = useRefusal();
  const needs = useNeeds();
  const errorText = useErrorText();
  // As the form was opened on it: the list may be read again under it.
  const [existing] = useState(props.source);
  const [whole] = useState(
    () =>
      new SecretWhole<Pick<Source, "updatedAt">, Change>(
        (source) => source.updatedAt,
      ),
  );
  const [engine, setEngine] = useState<SourceEngine>(
    existing?.engine ?? "postgres",
  );
  const [name, setName] = useState(existing?.name ?? "");
  const [host, setHost] = useState(existing?.host ?? "");
  const [port, setPort] = useState(
    String(existing?.port ?? DEFAULT_SOURCE_PORTS.postgres),
  );
  const [database, setDatabase] = useState(existing?.database ?? "");
  const [username, setUsername] = useState(existing?.username ?? "");
  const [password, setPassword] = useState("");
  const [certificate, setCertificate] = useState(existing?.tlsCa ?? "");
  const [allowPlaintext, setAllowPlaintext] = useState(
    existing?.allowPlaintext ?? false,
  );
  const [plaintextAsk, setPlaintextAsk] = useState(false);
  // Only an administrator of the instance relaxes TLS (ADR 0140); whoever
  // manages sources keeps a source relaxed, or takes it back.
  const mayRelax =
    useSession().data?.isAdmin === true || existing?.allowPlaintext === true;
  const [timeout, setTimeoutSeconds] = useState(
    String((existing?.queryTimeoutMs ?? 15_000) / 1000),
  );
  const [limit, setLimit] = useState(String(existing?.connectionLimit ?? 5));
  const [timeZone, setTimeZone] = useState(existing?.timeZone ?? "UTC");
  const [sideSchema, setSideSchema] = useState(existing?.sideSchema ?? "");
  const [replicaHost, setReplicaHost] = useState(existing?.replicaHost ?? "");
  const [replicaPort, setReplicaPort] = useState(
    existing?.replicaPort != null ? String(existing.replicaPort) : "",
  );
  const [replicaDatabase, setReplicaDatabase] = useState(
    existing?.replicaDatabase ?? "",
  );
  const [replicaUsername, setReplicaUsername] = useState(
    existing?.replicaUsername ?? "",
  );
  const [replicaPassword, setReplicaPassword] = useState("");
  const [busy, setBusy] = useState(false);

  // A saved password goes only where it went: a new address, engine, or
  // a connection in clear takes it typed again.
  const retype =
    existing !== undefined &&
    (engine !== existing.engine ||
      host.trim() !== existing.host ||
      Number(port) !== existing.port ||
      (allowPlaintext && !existing.allowPlaintext));
  // So does a replica's: its own, or the primary's typed beside it.
  const retypeReplica =
    existing !== undefined &&
    replicaHost.trim() !== "" &&
    (engine !== existing.engine ||
      (allowPlaintext && !existing.allowPlaintext) ||
      replicaHost.trim() !== existing.replicaHost ||
      Number(replicaPort || port) !== existing.replicaPort) &&
    (existing.replicaHost !== null || !password);

  function input(): SourceInput {
    const primaryPort = Number(port);
    const replica = replicaHost.trim();
    return {
      name: name.trim(),
      engine,
      host: host.trim(),
      port: primaryPort,
      database: database.trim(),
      username: username.trim(),
      password,
      tlsCa: allowPlaintext ? null : certificate.trim() || null,
      allowPlaintext,
      connectionLimit: Number(limit),
      queryTimeoutMs: Math.round(Number(timeout) * 1000),
      timeZone: timeZone.trim() || "UTC",
      sideSchema: sideSchema.trim() || null,
      replicaHost: replica || null,
      replicaPort: replica
        ? replicaPort.trim()
          ? Number(replicaPort)
          : primaryPort
        : null,
      replicaDatabase: replicaDatabase.trim() || null,
      replicaUsername: replicaUsername.trim() || null,
      replicaPassword: replicaPassword || null,
    };
  }

  /** What the form says of a source saved before; no password, the one kept. */
  function change(id: string) {
    const { password: typed, replicaPassword: typedReplica, ...next } = input();
    return {
      id,
      ...next,
      ...(typed ? { password: typed } : {}),
      ...(typedReplica ? { replicaPassword: typedReplica } : {}),
    };
  }

  // What the page holds that was not saved: leaving it asks first.
  const shown = JSON.stringify(input());
  const [kept] = useState(shown);
  const leave = useLeaveGuard(shown !== kept);

  /** Asks the server, one thing at a time, and says what it refuses. */
  async function send(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      refusal.say(cause);
    }
    setBusy(false);
  }

  /**
   * A test or a save, once the form holds what both need: said under the
   * field to fill, which takes the keyboard, where two greyed buttons said
   * nothing of which one was wanting.
   */
  async function run(action: () => Promise<void>) {
    refusal.clear();
    if (!needs.met(wanted())) return;
    await send(action);
  }

  async function test() {
    await run(async () => {
      const result = !existing
        ? await trpc.admin.sources.test.mutate(input())
        : shown === kept
          ? await trpc.admin.sources.check.mutate({ id: existing.id })
          : await trpc.admin.sources.testChange.mutate(change(existing.id));
      toast.success(
        result.replicaServerVersion
          ? t`Connected (primary ${{ version: result.serverVersion }}, replica ${{ replica: result.replicaServerVersion }})`
          : t`Connected (version ${{ version: result.serverVersion }})`,
      );
      // It connects, and a field added there would be refused.
      if (result.side) refusal.show(errorText({ code: result.side }));
    });
  }

  /** Saves it over the one the form opened on, or `over` any kept now. */
  function save(over = false) {
    return run(async () => {
      if (existing) {
        await whole.save({
          opened: existing,
          sent: change(existing.id),
          any: over,
          read: async () => {
            const list = await trpc.admin.sources.list.query();
            return list.find((item) => item.id === existing.id) ?? existing;
          },
          write: (one, kept) =>
            trpc.admin.sources.update.mutate({
              ...one,
              ...(kept ? { opened: kept.updatedAt } : {}),
            }),
        });
      } else {
        await trpc.admin.sources.create.mutate(input());
      }
      leave.release();
      props.onSaved();
    });
  }

  const databaseField = sourceDatabaseField(engine);
  const passwordKept = existing !== undefined && !retype;
  function wanted() {
    return sourceNeeds({
      name,
      database,
      host,
      username,
      password,
      passwordKept,
      replicaPassword,
      replicaPasswordAsked: retypeReplica,
      say: {
        name: t`Give the source a name.`,
        database:
          databaseField === "service"
            ? t`Give the service name.`
            : t`Give the database's name.`,
        host: t`Give the host the database answers at.`,
        username: t`Give the account to connect as.`,
        password: existing
          ? t`Type the password again.`
          : t`Give the account's password.`,
        replicaPassword: t`Type the replica's password.`,
      },
    });
  }
  const stillEmpty = new Set(
    wanted()
      .filter((need) => need.missing)
      .map((need) => need.field),
  );
  /** What the form asked of a field, until the field holds something. */
  function asked(field: string): string | null {
    return needs.invalid(field) && stillEmpty.has(field) ? needs.said : null;
  }
  /** What describes a field: what the form asked of it, then its own help. */
  function described(field: string, help?: string | false) {
    const wantedBy = asked(field) === null ? null : `${field}-wanted`;
    return [wantedBy, help].filter(Boolean).join(" ") || undefined;
  }
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="grid grid-cols-2 gap-3"
    >
      {leave.guard}
      <div className="col-span-2 flex flex-col gap-1">
        <Label htmlFor="source-name">{t`Name`}</Label>
        <Input
          id="source-name"
          autoFocus
          required
          aria-invalid={asked("source-name") !== null || undefined}
          aria-describedby={described("source-name")}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Wanted of="source-name" say={asked("source-name")} />
      </div>
      <fieldset className="col-span-2 flex flex-col gap-1">
        <legend className="mb-1 text-xs font-medium text-muted-foreground">
          {t`Engine`}
        </legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {SOURCE_ENGINES.map((value) => {
            const selected = engine === value;
            return (
              <label
                key={value}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-left text-sm hover:bg-muted focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring",
                  selected
                    ? "border-primary outline-1 outline-primary"
                    : "border-border",
                )}
              >
                <input
                  type="radio"
                  name="source-engine"
                  className="sr-only"
                  value={value}
                  checked={selected}
                  onChange={() => {
                    setEngine(value);
                    setPort(String(DEFAULT_SOURCE_PORTS[value]));
                  }}
                />
                <EngineMark engine={value} className="h-6 w-6" />
                <span className="min-w-0 truncate font-medium">
                  {ENGINE_NAMES[value]}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1">
        <Label htmlFor="source-database">
          {databaseField === "service" ? t`Service name` : t`Database`}
        </Label>
        <Input
          id="source-database"
          required
          aria-invalid={asked("source-database") !== null || undefined}
          aria-describedby={described("source-database")}
          value={database}
          onChange={(event) => setDatabase(event.target.value)}
        />
        <Wanted of="source-database" say={asked("source-database")} />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="source-host">{t`Host`}</Label>
        <Input
          id="source-host"
          placeholder="db.internal"
          required
          aria-invalid={asked("source-host") !== null || undefined}
          aria-describedby={described("source-host")}
          value={host}
          onChange={(event) => setHost(event.target.value)}
        />
        <Wanted of="source-host" say={asked("source-host")} />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="source-port">{t`Port`}</Label>
        <Input
          id="source-port"
          inputMode="numeric"
          value={port}
          onChange={(event) => setPort(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="source-username">{t`Account`}</Label>
        <Input
          id="source-username"
          autoComplete="off"
          required
          aria-invalid={asked("source-username") !== null || undefined}
          aria-describedby={described("source-username")}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
        />
        <Wanted of="source-username" say={asked("source-username")} />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="source-password">{t`Password`}</Label>
        <Input
          id="source-password"
          type="password"
          autoComplete="new-password"
          placeholder={passwordKept ? t`Unchanged` : undefined}
          required={!passwordKept}
          aria-invalid={asked("source-password") !== null || undefined}
          aria-describedby={described(
            "source-password",
            retype && "source-password-help",
          )}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <Wanted of="source-password" say={asked("source-password")} />
        {retype ? (
          <p
            id="source-password-help"
            className="text-xs text-muted-foreground"
          >
            {t`Type it again: a saved password goes only to the address, the engine and the encryption it was given for.`}
          </p>
        ) : null}
      </div>
      <div className="col-span-2 flex flex-col gap-2 rounded-md border border-border p-3">
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={allowPlaintext}
            disabled={!mayRelax && !allowPlaintext}
            onChange={(event) => {
              if (event.target.checked) {
                setPlaintextAsk(true);
                return;
              }
              setAllowPlaintext(false);
            }}
            aria-describedby="source-plaintext-help"
          />
          <span>
            <span className="font-medium">{t`Allow an unencrypted connection`}</span>
            <span
              id="source-plaintext-help"
              className="mt-0.5 block text-xs text-muted-foreground"
            >
              {t`Only when the database offers no TLS. The password and every row then travel in clear on the network. Prefer pasting a certificate below.`}
              {mayRelax
                ? null
                : ` ${t`Only an administrator of the instance can allow it.`}`}
            </span>
          </span>
        </label>
        <ConfirmDialog
          open={plaintextAsk}
          onOpenChange={setPlaintextAsk}
          title={t`Connect without encryption?`}
          description={t`This source will not use TLS. Anyone who can listen on the path between TableurDB and the database can read the password and every row. Continue only if you accept that risk for this source.`}
          confirmLabel={t`Connect without encryption`}
          danger
          onConfirm={() => {
            setAllowPlaintext(true);
            setCertificate("");
          }}
        />
      </div>
      {allowPlaintext ? null : (
        <div className="col-span-2 flex flex-col gap-1">
          <Label htmlFor="source-certificate">{t`Certificate (optional)`}</Label>
          <Textarea
            id="source-certificate"
            aria-describedby="source-certificate-help"
            className="min-h-24 font-mono text-xs"
            placeholder="-----BEGIN CERTIFICATE-----"
            value={certificate}
            onChange={(event) => setCertificate(event.target.value)}
          />
          <p
            id="source-certificate-help"
            className="text-xs text-muted-foreground"
          >
            {t`The server's internal certificate authority, or its self-signed certificate. Without one, the system's authorities are trusted.`}
          </p>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <Label htmlFor="source-timeout">{t`Time limit per query (seconds)`}</Label>
        <Input
          id="source-timeout"
          inputMode="numeric"
          value={timeout}
          onChange={(event) => setTimeoutSeconds(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="source-limit">{t`Connections at most`}</Label>
        <Input
          id="source-limit"
          inputMode="numeric"
          value={limit}
          onChange={(event) => setLimit(event.target.value)}
        />
      </div>
      <div className="col-span-2 flex flex-col gap-1">
        <Label htmlFor="source-time-zone">{t`Time zone`}</Label>
        <Input
          id="source-time-zone"
          list="source-time-zones"
          aria-describedby="source-time-zone-help"
          value={timeZone}
          onChange={(event) => setTimeZone(event.target.value)}
        />
        <datalist id="source-time-zones">
          {TIME_ZONES.map((zone) => (
            <option key={zone} value={zone} />
          ))}
        </datalist>
        <p id="source-time-zone-help" className="text-xs text-muted-foreground">
          {t`The zone of the dates and times the database stores without one.`}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="source-side-schema">{t`Schema kept for TableurDB (optional)`}</Label>
        <Input
          id="source-side-schema"
          value={sideSchema}
          placeholder="tableurdb"
          aria-describedby="source-side-schema-help"
          onChange={(event) => setSideSchema(event.target.value)}
        />
        <p
          id="source-side-schema-help"
          className="text-xs text-muted-foreground"
        >
          {t`Fields people add to this source's tables are kept there, one side table per exposed table (a database on MySQL and MariaDB, the account's own schema on Oracle). Left empty, TableurDB keeps them in its own database: they filter a view, but cannot sort or group it. The client's tables are never changed.`}
        </p>
      </div>
      <fieldset
        className="col-span-2 grid grid-cols-2 gap-3"
        aria-describedby="source-replica-help"
      >
        <legend className="mb-1 text-sm font-medium">
          {t`Read replica (optional)`}
        </legend>
        <p
          id="source-replica-help"
          className="col-span-2 text-xs text-muted-foreground"
        >
          {t`Grid and API reads use the replica when set; writes stay on the primary. If the replica is unreachable, reads fall back to the primary.`}
        </p>
        <div className="flex flex-col gap-1">
          <Label htmlFor="source-replica-host">{t`Replica host`}</Label>
          <Input
            id="source-replica-host"
            value={replicaHost}
            onChange={(event) => setReplicaHost(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="source-replica-port">{t`Replica port`}</Label>
          <Input
            id="source-replica-port"
            inputMode="numeric"
            value={replicaPort}
            placeholder={port}
            onChange={(event) => setReplicaPort(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="source-replica-database">{t`Replica database`}</Label>
          <Input
            id="source-replica-database"
            value={replicaDatabase}
            placeholder={database}
            onChange={(event) => setReplicaDatabase(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="source-replica-account">{t`Replica account`}</Label>
          <Input
            id="source-replica-account"
            autoComplete="off"
            value={replicaUsername}
            placeholder={username}
            onChange={(event) => setReplicaUsername(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="source-replica-password">{t`Replica password`}</Label>
          <Input
            id="source-replica-password"
            type="password"
            autoComplete="new-password"
            required={retypeReplica}
            aria-invalid={
              asked("source-replica-password") !== null || undefined
            }
            value={replicaPassword}
            placeholder={
              retypeReplica
                ? undefined
                : existing?.replicaHost
                  ? t`Unchanged`
                  : t`Same as primary when empty`
            }
            aria-describedby={described(
              "source-replica-password",
              retypeReplica && "source-replica-password-help",
            )}
            onChange={(event) => setReplicaPassword(event.target.value)}
          />
          <Wanted
            of="source-replica-password"
            say={asked("source-replica-password")}
          />
          {retypeReplica ? (
            <p
              id="source-replica-password-help"
              className="text-xs text-muted-foreground"
            >
              {t`Type it, even when it is the primary's: a saved password goes only to the address, the engine and the encryption it was given for.`}
            </p>
          ) : null}
        </div>
      </fieldset>
      <SavedMeanwhile
        className="col-span-2"
        refusal={refusal}
        busy={busy}
        onMine={() => save(true)}
        onTheirs={() => send(props.onTheirs)}
      />
      <div className="col-span-2 flex flex-wrap items-center justify-end gap-2">
        <Button
          variant="ghost"
          onClick={() => {
            // Cancel leaves what was changed on purpose: nothing to ask.
            leave.release();
            props.onClose();
          }}
        >
          {t`Cancel`}
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => void test()}>
          {t`Test the connection`}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <Spinner /> : null}
          {t`Save`}
        </Button>
      </div>
    </form>
  );
}
