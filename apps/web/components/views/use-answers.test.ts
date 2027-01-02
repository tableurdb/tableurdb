import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FormAnswer } from "./form-answers";
import { type Answers, useAnswers } from "./use-answers";

i18n.load("en", {});
i18n.activate("en");

type Opens = Record<string, FormAnswer>;

/**
 * The answers of a form drawn once for each of `steps`: what it would open
 * on then, and what its person answers before the next.
 */
function answersAfter(
  steps: ReadonlyArray<{ opens: Opens; answer?: [string, FormAnswer] }>,
): Answers {
  let last: Answers | undefined;
  const Form = () => {
    const [at, setAt] = useState(0);
    const answers = useAnswers({
      given: {},
      opens: steps[at]?.opens ?? {},
      locale: "en",
    });
    const answered = steps[at]?.answer;
    if (at < steps.length - 1) {
      setAt(at + 1);
      if (answered) answers.answer(...answered);
    }
    last = answers;
    return null;
  };
  renderToStaticMarkup(
    createElement(I18nProvider, { i18n }, createElement(Form)),
  );
  if (!last) throw new Error("no answers");
  return last;
}

describe("what was answered", () => {
  it("is what differs from what the form opened on, and no more", () => {
    const opens = { code: "FR-01", step: "Asked", lead: ["u1"] };
    const answers = answersAfter([
      { opens, answer: ["code", ""] },
      { opens, answer: ["note", "Seen twice"] },
      { opens, answer: ["lead", ["u1"]] },
      { opens },
    ]);
    expect(answers.answered()).toEqual({
      begun: { code: "", note: "Seen twice" },
      sent: {},
      linked: {},
    });
    expect(answersAfter([{ opens }]).answered().begun).toEqual({});
  });
});

describe("a field emptied", () => {
  it("opened on a value, and holds none", () => {
    const opens = { code: "FR-01", step: "Asked" };
    const answers = answersAfter([{ opens, answer: ["code", ""] }, { opens }]);
    expect(answers.emptied("code")).toBe(true);
    expect(answers.emptied("step")).toBe(false);
    expect(answers.emptied("note")).toBe(false);
  });

  it("is none that opened empty, whatever it would open on since", () => {
    const answers = answersAfter([{ opens: {} }, { opens: { lead: ["u1"] } }]);
    expect(answers.values).toEqual({});
    expect(answers.emptied("lead")).toBe(false);
  });
});
