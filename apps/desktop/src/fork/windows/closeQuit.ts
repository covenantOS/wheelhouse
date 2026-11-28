export interface CloseQuitWindow {
  readonly isDestroyed: () => boolean;
  readonly isVisible: () => boolean;
}

export const quitsWithLastVisibleWindow = (input: {
  readonly platform: NodeJS.Platform;
  readonly quitting: boolean;
  readonly others: ReadonlyArray<CloseQuitWindow>;
}): boolean =>
  input.platform !== "darwin" &&
  !input.quitting &&
  input.others.length > 0 &&
  input.others.every((other) => other.isDestroyed() || !other.isVisible());
