import { describe, expect, it } from "vitest";
import { embedCode } from "./made-link";

const FRAME =
  '<iframe src="https://grid.example.org/s/abc" title="Sign up &quot;now&quot; &amp; win" loading="lazy" style="width: 100%; height: 600px; border: 0"></iframe>';

describe("embedding a shared link", () => {
  const of = (sized?: boolean) =>
    embedCode("https://grid.example.org/s/abc", 'Sign up "now" & win', sized);

  it("writes the frame a site pastes, with the view's name made safe", () => {
    expect(of()).toBe(FRAME);
  });

  // The journeys play it in a site's page (`sharing.spec.ts`). It is written
  // here whole: a site keeps what it pasted, whatever the instance becomes.
  it("adds what gives the frame its height, for the link's instance alone", () => {
    expect(of(true)).toBe(`${FRAME}
<script>
addEventListener("message", (event) => {
  if (event.origin !== "https://grid.example.org") return;
  for (const frame of document.querySelectorAll("iframe")) {
    if (frame.contentWindow !== event.source) continue;
    const { height, from, to } = event.data;
    frame.style.height = height + "px";
    const { top } = frame.getBoundingClientRect();
    if (top + from < innerHeight / 8 || top + to > innerHeight) {
      frame.style.scrollMarginTop = innerHeight / 4 - from + "px";
      frame.scrollIntoView();
    }
  }
});
</script>`);
  });
});
