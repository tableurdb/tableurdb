/** The row a visitor corrects, submits, and sees sealed (row-story.astro). */
type Copy = Record<string, string>;
type State = "draft" | "submitted" | "locked" | "signed";

function play(story: HTMLElement): void {
  const copy = JSON.parse(story.dataset["copy"] ?? "{}") as Copy;
  const language = story.dataset["language"] ?? "en";
  const find = <T extends HTMLElement>(selector: string): T => {
    const found = story.querySelector<T>(selector);
    if (!found) throw new Error(`The story has no ${selector}`);
    return found;
  };
  const say = (key: string): string => copy[key] ?? "";
  const form = find<HTMLFormElement>("[data-edit]");
  const value = find<HTMLInputElement>('[name="value"]');
  const reason = find<HTMLInputElement>('[name="reason"]');
  const history = find<HTMLOListElement>("[data-history]");
  const chip = find("[data-state]");
  const says = find("[data-says]");
  const step = find<HTMLButtonElement>("[data-step]");
  const time = new Intl.DateTimeFormat(language === "fr" ? "fr-FR" : "en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

  let state: State = "draft";
  let kept = say("value");

  const element = (tag: string, text: string, className?: string) => {
    const made = document.createElement(tag);
    made.textContent = text;
    if (className) made.className = className;
    return made;
  };
  function record(who: string, did: string, ...more: Node[]): void {
    const row = element("li", "", "page-row");
    const what = element("p", "", "page-what");
    what.append(element("strong", who), ` ${did}`, ...more);
    row.append(element("span", time.format(new Date()), "page-date"), what);
    history.append(row);
  }
  function tell(key: string, refused = false): void {
    says.textContent = say(key);
    says.classList.toggle("refused", refused);
  }
  function show(next: State, action: string): void {
    state = next;
    chip.textContent = say(next);
    chip.classList.toggle("chip-signed", next === "signed");
    step.textContent = say(action);
    step.hidden = action === "";
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (state === "locked" || state === "signed") {
      value.value = kept;
      reason.value = "";
      tell(state === "signed" ? "refused" : "refusedLocked", true);
      return;
    }
    const typed = value.value.trim().replace(",", ".");
    if (!/^\d{1,4}(\.\d{1,2})?$/.test(typed)) {
      tell("number", true);
      value.focus();
      return;
    }
    const wanted = language === "fr" ? typed.replace(".", ",") : typed;
    if (wanted === kept) {
      tell("unchanged", true);
      value.focus();
      return;
    }
    const why = reason.value.trim();
    if (why === "") {
      tell("needsReason", true);
      reason.focus();
      return;
    }
    const change = element("span", `${say("fieldIs")} `, "change");
    change.append(
      element("del", kept),
      " → ",
      element("ins", `${wanted} ${say("unit")}`),
    );
    record(
      say("you"),
      say("youEdited"),
      change,
      element("span", `${say("reason")} ${why}`, "reason"),
    );
    kept = wanted;
    value.value = wanted;
    reason.value = "";
    if (state === "draft") show("draft", "submit");
    tell(state === "draft" ? "saved" : "toLock");
  });

  step.addEventListener("click", () => {
    if (state === "draft") {
      record(say("you"), say("youSubmitted"));
      show("submitted", "lock");
      tell("toLock");
    } else if (state === "submitted") {
      record("Grace", say("didLock"));
      show("locked", "sign");
      tell("toSign");
    } else if (state === "locked") {
      record("Iris", say("didSign"), element("span", say("meaning"), "reason"));
      show("signed", "again");
      tell("done");
    } else {
      while (history.children.length > 1) history.lastElementChild?.remove();
      kept = say("value");
      value.value = kept;
      reason.value = "";
      show("draft", "");
      tell("first");
      value.focus();
    }
  });
}

for (const story of document.querySelectorAll<HTMLElement>("[data-story]")) {
  play(story);
}
