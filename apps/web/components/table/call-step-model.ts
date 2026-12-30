import type { AutomationStep, CallMethod } from "@tableurdb/core";

export type CallStep = Extract<AutomationStep, { type: "call_webhook" }>;

/**
 * The same call by another method: one that only reads sends no body, and
 * what was written for one is no longer part of it.
 */
export function withMethod(action: CallStep, method: CallMethod): CallStep {
  const { method: _method, body, form, ...rest } = action;
  return {
    ...rest,
    ...(method === "POST" ? {} : { method }),
    ...(method === "GET" || body === undefined ? {} : { body }),
    ...(method === "GET" || body === undefined || !form ? {} : { form }),
  };
}

/** The same call with another body: a form is one that is written. */
export function withBody(action: CallStep, body: string): CallStep {
  const { body: _body, form, ...rest } = action;
  return body ? { ...rest, body, ...(form ? { form } : {}) } : rest;
}

/** The same call, its body a form's or a text's. */
export function asForm(action: CallStep, form: boolean): CallStep {
  const { form: _form, ...rest } = action;
  return form && rest.body !== undefined ? { ...rest, form } : rest;
}
