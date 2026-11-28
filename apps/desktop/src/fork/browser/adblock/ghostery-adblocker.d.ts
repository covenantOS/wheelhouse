/**
 * Minimal typing for `@ghostery/adblocker-electron` — the dependency is declared in
 * package.json but installed by the repo lead's lockfile pass. Matches the API surface
 * SpaceAdBlocker uses.
 */
declare module "@ghostery/adblocker-electron" {
  import type { Session } from "electron";

  export class ElectronBlocker {
    static fromPrebuiltAdsAndTracking(fetchImpl?: typeof fetch): Promise<ElectronBlocker>;
    enableBlockingInSession(session: Session): void;
    disableBlockingInSession(session: Session): void;
  }
}
