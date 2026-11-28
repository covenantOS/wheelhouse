import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  AreaInvokeRequest,
  WHEELHOUSE_AREA_EVENT_CHANNEL,
  type AreaMethodSpec,
  type AreaSpec,
  type WheelhouseArea,
} from "@t3tools/contracts";

type MethodTable = Record<string, AreaMethodSpec<Schema.Top, Schema.Top>>;
type EventTable = Record<string, Schema.Top>;

/** A lane handler's failure; its message reaches the renderer, so it never carries secrets. */
export class AreaHandlerError extends Schema.TaggedError<AreaHandlerError>()("AreaHandlerError", {
  area: Schema.String,
  method: Schema.String,
  message: Schema.String,
}) {}

export class AreaNotRegisteredError extends Schema.TaggedError<AreaNotRegisteredError>()(
  "AreaNotRegisteredError",
  { area: Schema.String, method: Schema.String },
) {
  override get message(): string {
    return `No handler for ${this.area}.${this.method}.`;
  }
}

export type AreaHandlers<M extends MethodTable> = {
  readonly [K in keyof M]?: (
    input: M[K]["input"]["Type"],
  ) => Effect.Effect<M[K]["output"]["Type"], AreaHandlerError>;
};

type AreaDispatchError = AreaNotRegisteredError | AreaHandlerError | Schema.SchemaError;
type RegisteredMethod = (
  raw: unknown,
) => Effect.Effect<unknown, AreaHandlerError | Schema.SchemaError>;
type UntypedHandler = (input: unknown) => Effect.Effect<unknown, AreaHandlerError>;
type UntypedCodec = (value: unknown) => Effect.Effect<unknown, Schema.SchemaError>;

const untypedDecoder = (schema: Schema.Top) => Schema.decodeUnknownEffect(schema) as UntypedCodec;
const untypedEncoder = (schema: Schema.Top) => Schema.encodeUnknownEffect(schema) as UntypedCodec;

/**
 * Main side of the wave 2 area bridge: lanes register handlers for their `AreaSpec`, and one
 * trusted IPC channel dispatches to them with the spec's schemas. Events go to every app window.
 */
export class WheelhouseAreaBridge extends Context.Service<
  WheelhouseAreaBridge,
  {
    readonly register: <A extends WheelhouseArea, M extends MethodTable, E extends EventTable>(
      spec: AreaSpec<A, M, E>,
      handlers: AreaHandlers<M>,
    ) => Effect.Effect<void>;
    readonly emit: <A extends WheelhouseArea, M extends MethodTable, E extends EventTable>(
      spec: AreaSpec<A, M, E>,
      event: keyof E & string,
      payload: E[keyof E & string]["Type"],
    ) => Effect.Effect<void, Schema.SchemaError>;
    readonly dispatch: (raw: unknown) => Effect.Effect<unknown, AreaDispatchError>;
  }
>()("@t3tools/desktop/fork/areas/areaRegistry/WheelhouseAreaBridge") {}

export const makeAreaBridge = (
  send: (channel: string, payload: unknown) => Effect.Effect<void>,
) => {
  const methods = new Map<string, RegisteredMethod>();
  const decodeRequest = Schema.decodeUnknownEffect(AreaInvokeRequest);

  const register: WheelhouseAreaBridge["Service"]["register"] = (spec, handlers) =>
    Effect.sync(() => {
      const table = handlers as Readonly<Record<string, UntypedHandler | undefined>>;
      for (const [name, method] of Object.entries(spec.methods)) {
        const handler = table[name];
        if (handler === undefined) continue;
        const decode = untypedDecoder(method.input);
        const encode = untypedEncoder(method.output);
        methods.set(`${spec.area}.${name}`, (raw) =>
          decode(raw).pipe(Effect.flatMap(handler), Effect.flatMap(encode)),
        );
      }
    });

  const emit: WheelhouseAreaBridge["Service"]["emit"] = (spec, event, payload) => {
    const schema = spec.events[event];
    if (schema === undefined) return Effect.void;
    return untypedEncoder(schema)(payload).pipe(
      Effect.flatMap((encoded) =>
        send(WHEELHOUSE_AREA_EVENT_CHANNEL, { area: spec.area, event, payload: encoded }),
      ),
    );
  };

  const dispatch = (raw: unknown): Effect.Effect<unknown, AreaDispatchError> =>
    decodeRequest(raw).pipe(
      Effect.flatMap((request): Effect.Effect<unknown, AreaDispatchError> => {
        const method = methods.get(`${request.area}.${request.method}`);
        return method === undefined
          ? Effect.fail(new AreaNotRegisteredError({ area: request.area, method: request.method }))
          : method(request.input);
      }),
    );

  return WheelhouseAreaBridge.of({ register, emit, dispatch });
};
