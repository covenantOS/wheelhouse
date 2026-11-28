// @effect-diagnostics globalJsonInEffect:off - the tokenizer file is read once at startup.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { HISTORY_EMBEDDING_MODEL } from "@t3tools/contracts";

import { WordPieceTokenizer, type TokenizerJson } from "./Tokenizer.ts";

export class EmbedderError extends Schema.TaggedError<EmbedderError>()("EmbedderError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

/** bge-small-en-v1.5's hidden size; the int8 store is one byte per dimension. */
export const EMBEDDING_DIMENSIONS = 384;

export interface Embedder {
  readonly model: string;
  readonly dimensions: number;
  readonly embed: (texts: ReadonlyArray<string>) => Effect.Effect<Float32Array[], EmbedderError>;
}

/** The text one page contributes: title, host and the first 1.5k characters of readable text. */
export const embeddingText = (input: {
  readonly title: string;
  readonly url: string;
  readonly text: string | null;
}): string => {
  const host = (() => {
    try {
      return new URL(input.url).host;
    } catch {
      return "";
    }
  })();
  return [input.title, host, input.text ?? ""].filter((part) => part !== "").join("\n");
};

/** L2-normalized so a dot product is the cosine similarity. */
const normalizeVector = (vector: Float32Array): Float32Array => {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum);
  if (length === 0) return vector;
  const out = new Float32Array(vector.length);
  for (let index = 0; index < vector.length; index += 1) {
    out[index] = (vector[index] ?? 0) / length;
  }
  return out;
};

/** Symmetric int8 quantization: one scale per vector, stored beside the bytes. */
export const quantize = (
  vector: Float32Array,
): { readonly bytes: Uint8Array; readonly scale: number } => {
  let max = 0;
  for (const value of vector) max = Math.max(max, Math.abs(value));
  const scale = max === 0 ? 1 : max / 127;
  const bytes = new Uint8Array(vector.length);
  for (let index = 0; index < vector.length; index += 1) {
    const quantized = Math.round((vector[index] ?? 0) / scale);
    bytes[index] = Math.max(0, Math.min(255, quantized + 128));
  }
  return { bytes, scale };
};

/** The dot product of a float query and an int8 vector, without materializing the vector. */
export const dotQuantized = (query: Float32Array, bytes: Int8Array, scale: number): number => {
  let sum = 0;
  const length = Math.min(query.length, bytes.length);
  for (let index = 0; index < length; index += 1) {
    sum += (query[index] ?? 0) * (bytes[index] ?? 0);
  }
  return sum * scale;
};

interface OrtSession {
  readonly inputNames: ReadonlyArray<string>;
  run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array }>>;
}

interface OrtModule {
  readonly Tensor: new (type: string, data: BigInt64Array, dims: ReadonlyArray<number>) => unknown;
  readonly InferenceSession: {
    create: (path: string) => Promise<OrtSession>;
  };
}

export interface OnnxEmbedderOptions {
  /** Directory holding `model_quantized.onnx` and `tokenizer.json`. */
  readonly modelDir: string;
  /** Directory whose `node_modules/onnxruntime-node` is loaded; defaults to the app's own. */
  readonly runtimeDir?: string;
  readonly batchSize?: number;
}

const loadRuntime = async (runtimeDir: string | undefined): Promise<OrtModule> => {
  if (runtimeDir === undefined) {
    throw new Error("onnxruntime-node is not bundled; set WHEELHOUSE_EMBED_MODEL_DIR to load it.");
  }
  const specifier = "onnxruntime-node";
  const { createRequire } = await import("node:module");
  const require = createRequire(`${runtimeDir}/package.json`);
  return require(specifier) as OrtModule;
};

/**
 * The local embedder: bge-small-en-v1.5, int8 ONNX, CLS pooling,
 * L2 normalized. It runs in a utility process on this machine and never sends text anywhere.
 */
export const makeOnnxEmbedder = Effect.fn("Embedder.make")(function* (
  options: OnnxEmbedderOptions,
): Effect.fn.Return<Embedder, EmbedderError> {
  const fs = yield* Effect.tryPromise({
    try: () => import("node:fs/promises"),
    catch: (cause) => new EmbedderError({ operation: "load", message: String(cause) }),
  });
  const tokenizerJson = yield* Effect.tryPromise({
    try: async () =>
      JSON.parse(await fs.readFile(`${options.modelDir}/tokenizer.json`, "utf8")) as TokenizerJson,
    catch: (cause) =>
      new EmbedderError({
        operation: "load",
        message: `No tokenizer at ${options.modelDir}: ${String(cause)}`,
      }),
  });
  const tokenizer = new WordPieceTokenizer(tokenizerJson);
  const runtime = yield* Effect.tryPromise({
    try: () => loadRuntime(options.runtimeDir),
    catch: (cause) =>
      new EmbedderError({
        operation: "load",
        message: `onnxruntime-node is not installed: ${String(cause)}`,
      }),
  });
  const session = yield* Effect.tryPromise({
    try: () => runtime.InferenceSession.create(`${options.modelDir}/model_quantized.onnx`),
    catch: (cause) =>
      new EmbedderError({ operation: "load", message: `No model: ${String(cause)}` }),
  });
  const batchSize = options.batchSize ?? 8;

  const embedBatch = async (texts: ReadonlyArray<string>): Promise<Float32Array[]> => {
    const encoded = tokenizer.encodeBatch(texts);
    const dims = [encoded.batchSize, encoded.sequenceLength];
    const feeds: Record<string, unknown> = {
      input_ids: new runtime.Tensor("int64", encoded.inputIds, dims),
      attention_mask: new runtime.Tensor("int64", encoded.attentionMask, dims),
    };
    if (session.inputNames.includes("token_type_ids")) {
      feeds.token_type_ids = new runtime.Tensor("int64", encoded.tokenTypeIds, dims);
    }
    const output = await session.run(feeds);
    const hidden = output.last_hidden_state?.data;
    if (hidden === undefined) throw new Error("The model returned no last_hidden_state.");
    const vectors: Float32Array[] = [];
    for (let row = 0; row < encoded.batchSize; row += 1) {
      const offset = row * encoded.sequenceLength * EMBEDDING_DIMENSIONS;
      vectors.push(
        normalizeVector(new Float32Array(hidden.slice(offset, offset + EMBEDDING_DIMENSIONS))),
      );
    }
    return vectors;
  };

  return {
    model: HISTORY_EMBEDDING_MODEL,
    dimensions: EMBEDDING_DIMENSIONS,
    embed: (texts) =>
      Effect.tryPromise({
        try: async () => {
          const vectors: Float32Array[] = [];
          for (let start = 0; start < texts.length; start += batchSize) {
            vectors.push(...(await embedBatch(texts.slice(start, start + batchSize))));
          }
          return vectors;
        },
        catch: (cause) => new EmbedderError({ operation: "embed", message: String(cause) }),
      }),
  } satisfies Embedder;
});
