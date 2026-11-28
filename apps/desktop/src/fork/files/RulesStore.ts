/**
 * Taught download rules in `<userData>/slp-browser/
 * download-rules.json`. The desktop store's `download_rules` table has no API yet
 *; the contract shape is the same, so moving them later is a copy.
 */
import type { DownloadRule } from "@t3tools/contracts";

export interface RulesIo {
  readonly read: () => Promise<string | null>;
  readonly write: (text: string) => Promise<void>;
}

export interface RulesStore {
  readonly list: () => Promise<ReadonlyArray<DownloadRule>>;
  readonly add: (rule: DownloadRule) => Promise<void>;
  readonly remove: (id: DownloadRule["id"]) => Promise<void>;
}

const MAX_RULES = 2_000;

export const makeRulesStore = (io: RulesIo): RulesStore => {
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <A>(run: () => Promise<A>): Promise<A> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };
  const load = async (): Promise<DownloadRule[]> => {
    const text = await io.read();
    if (text === null) return [];
    try {
      const parsed = JSON.parse(text) as { rules?: DownloadRule[] };
      return Array.isArray(parsed.rules) ? parsed.rules : [];
    } catch {
      return [];
    }
  };
  const save = (rules: ReadonlyArray<DownloadRule>) =>
    io.write(JSON.stringify({ version: 1, rules: rules.slice(-MAX_RULES) }));

  return {
    list: () => exclusive(load),
    add: (rule) =>
      exclusive(async () => {
        const rules = await load();
        const same = (other: DownloadRule) =>
          other.origin === rule.origin &&
          other.namePattern === rule.namePattern &&
          other.mime === rule.mime;
        await save([...rules.filter((other) => !same(other)), rule]);
      }),
    remove: (id) =>
      exclusive(async () => {
        await save((await load()).filter((rule) => rule.id !== id));
      }),
  };
};
