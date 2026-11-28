/**
 * The open Flow task or project, for the download sorter. The
 * apps lane owns the context bus; whoever wires it passes a provider here, so this lane never
 * imports the bus.
 */
export interface FlowContext {
  readonly client: string | null;
  readonly project: string | null;
}

type Provider = () => FlowContext | null;

let provider: Provider | null = null;

/** @public */
export const setFlowContextProvider = (next: Provider | null): void => {
  provider = next;
};

export const currentFlowContext = (): FlowContext | null => {
  try {
    return provider?.() ?? null;
  } catch {
    return null;
  }
};
