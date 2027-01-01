export interface Notice {
  close(): void;
}
export interface Needs {
  key: string;
  title: string;
  reason: string;
}
export interface Notices {
  update(items: Needs[]): void;
  gone(key: string, n: Notice): void;
  readonly size: number;
  clear(): void;
}
export function notices(show: (item: Needs) => Notice | null): Notices;
