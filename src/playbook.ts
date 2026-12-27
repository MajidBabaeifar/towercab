// MET-74: the 36 metrics of the owner's playbook, in general form: which panel each is in and which
// metric stands for it. The metrics themselves are in metrics.ts.

export interface PlaybookRow {
  n: number;
  name: string;
  /** a metric cannot apply: why, in a sentence */
  never?: string;
}

export const PLAYBOOK: PlaybookRow[] = [
  { n: 1, name: 'Time to a committed intent' },
  { n: 2, name: 'Intent survival rate' },
  { n: 3, name: 'Intent edits after the spec exists' },
  { n: 4, name: 'Intent to spec time' },
  { n: 5, name: 'Spec rework after building starts' },
  { n: 6, name: 'Merged from the first pass' },
  { n: 7, name: 'Plan approval to merged pull request' },
  { n: 8, name: 'Rework cycles per change' },
  { n: 9, name: 'Merged change matches the plan' },
  { n: 10, name: 'Repeated mistakes' },
  { n: 11, name: "New team member's first merged change", never: 'This does not apply here: a Towercab serves one owner, so no new team member joins it.' },
  { n: 12, name: 'Policy change to updated skill' },
  { n: 13, name: 'Review findings citing policy' },
  { n: 14, name: 'Sessions at once while quality holds' },
  { n: 15, name: 'Share of the day spent steering' },
  { n: 16, name: 'Merged per week beside rework' },
  { n: 17, name: 'First-pass CI success' },
  { n: 18, name: 'Review time per pull request' },
  { n: 19, name: 'Change failure rate' },
  { n: 20, name: 'Eval pass rate' },
  { n: 21, name: 'Incident to permanent eval' },
  { n: 22, name: 'Regressions caught in CI or production' },
  { n: 23, name: 'Time to first review' },
  { n: 24, name: 'Review comments resolved without a person' },
  { n: 25, name: 'Defects caught before merge or escaped' },
  { n: 26, name: 'Wait at each approval gate' },
  { n: 27, name: 'Gate violations reaching production' },
  { n: 28, name: 'Pipeline failures handled without a person' },
  { n: 29, name: 'DORA metrics' },
  { n: 30, name: 'Breach to an intent in the queue' },
  { n: 31, name: 'Findings that became merged fixes' },
  { n: 32, name: 'Repeat incidents of one kind' },
  { n: 33, name: 'Repositories on a scan schedule' },
  { n: 34, name: 'Finding to patch in review' },
  { n: 35, name: 'Vulnerabilities found by a scan or elsewhere' },
  { n: 36, name: 'Findings per scan' },
];
