/** The time zones a list offers: UTC, then those the browser knows. */
export const TIME_ZONES: readonly string[] = [
  "UTC",
  ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC"),
];

/** The same, with the one already kept when the browser has another name for it. */
export function timeZonesWith(kept: string): readonly string[] {
  return kept === "" || TIME_ZONES.includes(kept)
    ? TIME_ZONES
    : [kept, ...TIME_ZONES];
}
