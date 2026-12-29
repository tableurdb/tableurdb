import { describe, expect, it } from "vitest";
import { asForm, type CallStep, withBody, withMethod } from "./call-step-model";

const call: CallStep = {
  type: "call_webhook",
  url: "https://api.example.org/orders",
  headers: { "X-Team": "desk" },
};

describe("a call's method and body, as the editor changes them", () => {
  it("keeps POST unsaid, and the body under another method that sends one", () => {
    const written = asForm(withBody(call, "a={{name}}"), true);
    expect(withMethod(written, "PUT")).toEqual({
      ...call,
      method: "PUT",
      body: "a={{name}}",
      form: true,
    });
    expect(withMethod(withMethod(written, "PUT"), "POST")).toEqual(written);
  });

  it("leaves nothing the server would refuse", () => {
    const written = asForm(withBody(call, "a={{name}}"), true);
    // A call that only reads has no body, and a form is one that is written.
    expect(withMethod(written, "GET")).toEqual({ ...call, method: "GET" });
    expect(withBody(written, "")).toEqual(call);
    expect(asForm(call, true)).toEqual(call);
    expect(asForm(written, false)).toEqual({ ...call, body: "a={{name}}" });
  });
});
