/**
 * TOTP seeds at rest: `<userData>/slp-browser/totp-seeds.json`, one safeStorage-encrypted blob
 * per `origin#username`. Only the desktop main process opens it. The vault never returns a seed
 * to any caller outside the broker, and listing yields usernames only.
 */
import { parseTotpSecret, type TotpSecret } from "./totp.ts";

export interface SeedVaultIo {
  readonly read: () => Promise<string | null>;
  readonly write: (text: string) => Promise<void>;
  readonly encrypt: (text: string) => Promise<string>;
  readonly decrypt: (blob: string) => Promise<string>;
}

interface VaultFile {
  readonly version: 1;
  readonly entries: Record<string, string>;
}

export interface SeedVault {
  readonly get: (origin: string, username: string | null) => Promise<TotpSecret | null>;
  readonly usernames: (origin: string) => Promise<ReadonlyArray<string>>;
  readonly put: (origin: string, username: string, secretText: string) => Promise<boolean>;
  readonly remove: (origin: string, username: string) => Promise<void>;
}

const keyOf = (origin: string, username: string) => `${origin}#${username}`;

export const makeSeedVault = (io: SeedVaultIo): SeedVault => {
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <A>(run: () => Promise<A>): Promise<A> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };
  const load = async (): Promise<VaultFile> => {
    const text = await io.read();
    if (text === null) return { version: 1, entries: {} };
    try {
      const parsed = JSON.parse(text) as Partial<VaultFile>;
      return { version: 1, entries: parsed.entries ?? {} };
    } catch {
      return { version: 1, entries: {} };
    }
  };

  return {
    get: (origin, username) =>
      exclusive(async () => {
        const file = await load();
        const key =
          username === null
            ? Object.keys(file.entries).find((entry) => entry.startsWith(`${origin}#`))
            : keyOf(origin, username);
        const blob = key === undefined ? undefined : file.entries[key];
        if (blob === undefined) return null;
        try {
          return parseTotpSecret(await io.decrypt(blob));
        } catch {
          return null;
        }
      }),
    usernames: (origin) =>
      exclusive(async () =>
        Object.keys((await load()).entries)
          .filter((entry) => entry.startsWith(`${origin}#`))
          .map((entry) => entry.slice(origin.length + 1)),
      ),
    put: (origin, username, secretText) =>
      exclusive(async () => {
        if (parseTotpSecret(secretText) === null) return false;
        const file = await load();
        await io.write(
          JSON.stringify({
            version: 1,
            entries: {
              ...file.entries,
              [keyOf(origin, username)]: await io.encrypt(secretText.trim()),
            },
          }),
        );
        return true;
      }),
    remove: (origin, username) =>
      exclusive(async () => {
        const file = await load();
        const { [keyOf(origin, username)]: _removed, ...rest } = file.entries;
        await io.write(JSON.stringify({ version: 1, entries: rest }));
      }),
  };
};
