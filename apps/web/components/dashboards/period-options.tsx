import { useLingui } from "@lingui/react/macro";

/** What a group of dates may cover, as the entries of a list. */
export function PeriodOptions() {
  const { t } = useLingui();
  return (
    <>
      <option value="day">{t`Day`}</option>
      <option value="week">{t`Week`}</option>
      <option value="month">{t`Month`}</option>
      <option value="quarter">{t`Quarter`}</option>
      <option value="year">{t`Year`}</option>
    </>
  );
}
