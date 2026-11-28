/**
 * A BERT WordPiece tokenizer, enough for bge-small-en-v1.5. The
 * model's `tokenizer.json` supplies the vocabulary and the special tokens; the normalizer and the
 * pre-tokenizer are the BERT defaults the file declares, implemented here so the desktop needs no
 * tokenizer runtime.
 */

export interface TokenizerJson {
  readonly model: {
    readonly type: string;
    readonly unk_token: string;
    readonly continuing_subword_prefix: string;
    readonly max_input_chars_per_word: number;
    readonly vocab: Readonly<Record<string, number>>;
  };
  readonly added_tokens?: ReadonlyArray<{ readonly id: number; readonly content: string }>;
  readonly truncation?: { readonly max_length?: number };
}

export interface EncodedBatch {
  readonly inputIds: BigInt64Array;
  readonly attentionMask: BigInt64Array;
  readonly tokenTypeIds: BigInt64Array;
  readonly batchSize: number;
  readonly sequenceLength: number;
}

const CLS = "[CLS]";
const SEP = "[SEP]";
const PAD = "[PAD]";
const UNK = "[UNK]";

const isWhitespace = (char: string): boolean =>
  char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f" || char === "\v";

const isPunctuation = (char: string): boolean => {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 33 && code <= 47) return true;
  if (code >= 58 && code <= 64) return true;
  if (code >= 91 && code <= 96) return true;
  if (code >= 123 && code <= 126) return true;
  return /\p{P}/u.test(char);
};

const isControl = (char: string): boolean => {
  const code = char.codePointAt(0) ?? 0;
  if (code === 0 || code === 0xfffd) return true;
  if (code < 32) return !isWhitespace(char);
  return /\p{Cc}|\p{Cf}/u.test(char);
};

/** BERT's normalizer: clean control characters, lowercase, strip accents. */
export const normalize = (text: string): string => {
  const cleaned = [...text].filter((char) => !isControl(char)).join("");
  return cleaned
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase();
};

/** BERT's pre-tokenizer: whitespace and punctuation each become their own word. */
export const preTokenize = (text: string): ReadonlyArray<string> => {
  const words: string[] = [];
  let current = "";
  for (const char of text) {
    if (isWhitespace(char)) {
      if (current !== "") words.push(current);
      current = "";
      continue;
    }
    if (isPunctuation(char)) {
      if (current !== "") words.push(current);
      words.push(char);
      current = "";
      continue;
    }
    current += char;
  }
  if (current !== "") words.push(current);
  return words;
};

export class WordPieceTokenizer {
  private readonly vocab: Readonly<Record<string, number>>;
  private readonly maxChars: number;
  private readonly prefix: string;
  readonly maxLength: number;

  constructor(json: TokenizerJson) {
    this.vocab = json.model.vocab;
    this.maxChars = json.model.max_input_chars_per_word;
    this.prefix = json.model.continuing_subword_prefix;
    this.maxLength = Math.min(json.truncation?.max_length ?? 512, 512);
  }

  idOf(token: string): number {
    return this.vocab[token] ?? this.vocab[UNK] ?? 100;
  }

  /** Greedy longest-match-first, the WordPiece algorithm. */
  wordPieces(word: string): ReadonlyArray<string> {
    if (word.length > this.maxChars) return [UNK];
    const pieces: string[] = [];
    let start = 0;
    while (start < word.length) {
      let end = word.length;
      let found: string | null = null;
      while (start < end) {
        const candidate = (start > 0 ? this.prefix : "") + word.slice(start, end);
        if (this.vocab[candidate] !== undefined) {
          found = candidate;
          break;
        }
        end -= 1;
      }
      if (found === null) return [UNK];
      pieces.push(found);
      start = end;
    }
    return pieces;
  }

  tokenize(text: string): ReadonlyArray<number> {
    const ids: number[] = [this.idOf(CLS)];
    for (const word of preTokenize(normalize(text))) {
      for (const piece of this.wordPieces(word)) {
        ids.push(this.idOf(piece));
        if (ids.length >= this.maxLength - 1) break;
      }
      if (ids.length >= this.maxLength - 1) break;
    }
    ids.push(this.idOf(SEP));
    return ids;
  }

  /** Pads a batch to the longest sequence, capped at the model's max length. */
  encodeBatch(texts: ReadonlyArray<string>): EncodedBatch {
    const encoded = texts.map((text) => this.tokenize(text));
    const sequenceLength = Math.max(1, ...encoded.map((ids) => ids.length));
    const batchSize = encoded.length;
    const inputIds = new BigInt64Array(batchSize * sequenceLength);
    const attentionMask = new BigInt64Array(batchSize * sequenceLength);
    const tokenTypeIds = new BigInt64Array(batchSize * sequenceLength);
    const padId = this.idOf(PAD);
    encoded.forEach((ids, row) => {
      for (let column = 0; column < sequenceLength; column += 1) {
        const index = row * sequenceLength + column;
        const id = ids[column];
        inputIds[index] = BigInt(id ?? padId);
        attentionMask[index] = id === undefined ? 0n : 1n;
        tokenTypeIds[index] = 0n;
      }
    });
    return { inputIds, attentionMask, tokenTypeIds, batchSize, sequenceLength };
  }
}
