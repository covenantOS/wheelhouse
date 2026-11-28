/**
 * The device side of Keystone's sealed session vault (`x25519-hkdf-sha256+aes-256-gcm`, see
 * packages/contracts/src/fork/secrets.ts). Keystone stores ciphertext and can open nothing; `aad`
 * binds the ciphertext to its client, site and version so a stored blob cannot be replayed.
 */
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  SEALED_SESSION_ALGORITHM,
  type DeviceKey,
  type SealedSessionEnvelope,
  type SessionStatePlain,
} from "@t3tools/contracts";

const INFO = "wheelhouse-session-vault/v1";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface DeviceKeyPair {
  readonly id: DeviceKey["id"];
  readonly publicKey: string;
  readonly privateKeyPkcs8: string;
}

const subtle = globalThis.crypto.subtle;
const X25519 = { name: "X25519" } as const;

const bytesOf = (...parts: ReadonlyArray<Uint8Array>): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(Buffer.from(text, "base64"));
const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const textBytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

const sha256Hex = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
  Buffer.from(await subtle.digest("SHA-256", bytes)).toString("hex");

const rawPublic = async (key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await subtle.exportKey("raw", key));

const publicFromRaw = (raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> =>
  subtle.importKey("raw", raw, X25519, true, []);

export const generateDeviceKey = async (id: DeviceKey["id"]): Promise<DeviceKeyPair> => {
  const pair = await subtle.generateKey(X25519, true, ["deriveBits"]);
  const privateKeyPkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", pair.privateKey));
  return {
    id,
    publicKey: toBase64(await rawPublic(pair.publicKey)),
    privateKeyPkcs8: toBase64(privateKeyPkcs8),
  };
};

const aadFor = (client: string, site: string, version: number) =>
  textBytes(`${client}|${site}|${version}`);

const wrapKeyFor = async (
  shared: ArrayBuffer,
  ephemeralPublic: Uint8Array<ArrayBuffer>,
  devicePublic: Uint8Array<ArrayBuffer>,
  deviceKeyId: string,
): Promise<CryptoKey> => {
  const material = await subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: bytesOf(ephemeralPublic, devicePublic),
      info: textBytes(`${INFO}|${deviceKeyId}`),
    },
    material,
    256,
  );
  return subtle.importKey("raw", bits, "AES-GCM", false, ["encrypt", "decrypt"]);
};

const contentKeyOf = (raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> =>
  subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

const gcmSeal = async (
  key: CryptoKey,
  plaintext: Uint8Array<ArrayBuffer>,
  aad: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> => {
  const nonce = Uint8Array.from(SecureRandom.randomBytesUnsafe(NONCE_BYTES));
  const sealed = await subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: TAG_BYTES * 8 },
    key,
    plaintext,
  );
  return bytesOf(nonce, new Uint8Array(sealed));
};

const gcmOpen = async (
  key: CryptoKey,
  packed: Uint8Array<ArrayBuffer>,
  aad: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> => {
  const nonce = packed.slice(0, NONCE_BYTES);
  const body = packed.slice(NONCE_BYTES);
  return new Uint8Array(
    await subtle.decrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: TAG_BYTES * 8 },
      key,
      body,
    ),
  );
};

export interface SealInput {
  readonly client: SealedSessionEnvelope["client"];
  readonly site: SealedSessionEnvelope["site"];
  readonly version: number;
  readonly state: SessionStatePlain;
  readonly recipients: ReadonlyArray<Pick<DeviceKey, "id" | "publicKey">>;
  readonly sealedBy: DeviceKey["id"];
  readonly sealedAt: string;
}

export const sealSession = async (input: SealInput): Promise<SealedSessionEnvelope> => {
  if (input.recipients.length === 0) throw new Error("A sealed session needs at least one device.");
  const contentKeyBytes = Uint8Array.from(SecureRandom.randomBytesUnsafe(32));
  const contentKey = await contentKeyOf(contentKeyBytes);
  const aad = aadFor(input.client, input.site, input.version);
  const packed = await gcmSeal(contentKey, textBytes(JSON.stringify(input.state)), aad);
  const nonce = packed.slice(0, NONCE_BYTES);
  const ciphertext = packed.slice(NONCE_BYTES);
  const wrappedKeys = await Promise.all(
    input.recipients.map(async (recipient) => {
      const ephemeral = await subtle.generateKey(X25519, true, ["deriveBits"]);
      const devicePublic = fromBase64(recipient.publicKey);
      const shared = await subtle.deriveBits(
        { name: "X25519", public: await publicFromRaw(devicePublic) },
        ephemeral.privateKey,
        256,
      );
      const ephemeralPublic = await rawPublic(ephemeral.publicKey);
      const wrapKey = await wrapKeyFor(shared, ephemeralPublic, devicePublic, recipient.id);
      return {
        deviceKeyId: recipient.id,
        ephemeralPublicKey: toBase64(ephemeralPublic),
        wrappedKey: toBase64(await gcmSeal(wrapKey, contentKeyBytes, aad)),
      };
    }),
  );
  return {
    algorithm: SEALED_SESSION_ALGORITHM,
    client: input.client,
    site: input.site,
    version: input.version,
    nonce: toBase64(nonce),
    ciphertext: toBase64(ciphertext),
    ciphertextSha256: await sha256Hex(ciphertext),
    wrappedKeys: wrappedKeys as never,
    sealedBy: input.sealedBy,
    sealedAt: input.sealedAt as never,
  };
};

export class SealedSessionError extends Schema.TaggedError<SealedSessionError>()(
  "SealedSessionError",
  {
    message: Schema.String,
  },
) {}

export const openSession = async (
  envelope: SealedSessionEnvelope,
  device: DeviceKeyPair,
): Promise<SessionStatePlain> => {
  const entry = envelope.wrappedKeys.find((candidate) => candidate.deviceKeyId === device.id);
  if (entry === undefined)
    throw new SealedSessionError({ message: "This device was not granted that session." });
  const ciphertext = fromBase64(envelope.ciphertext);
  if ((await sha256Hex(ciphertext)) !== envelope.ciphertextSha256) {
    throw new SealedSessionError({ message: "The sealed session does not match its checksum." });
  }
  const aad = aadFor(envelope.client, envelope.site, envelope.version);
  try {
    const privateKey = await subtle.importKey(
      "pkcs8",
      fromBase64(device.privateKeyPkcs8),
      X25519,
      false,
      ["deriveBits"],
    );
    const ephemeralPublic = fromBase64(entry.ephemeralPublicKey);
    const shared = await subtle.deriveBits(
      { name: "X25519", public: await publicFromRaw(ephemeralPublic) },
      privateKey,
      256,
    );
    const wrapKey = await wrapKeyFor(
      shared,
      ephemeralPublic,
      fromBase64(device.publicKey),
      device.id,
    );
    const contentKey = await contentKeyOf(
      await gcmOpen(wrapKey, fromBase64(entry.wrappedKey), aad),
    );
    const plain = await gcmOpen(contentKey, bytesOf(fromBase64(envelope.nonce), ciphertext), aad);
    return JSON.parse(new TextDecoder().decode(plain)) as SessionStatePlain;
  } catch {
    throw new SealedSessionError({
      message: "The sealed session could not be opened on this device.",
    });
  }
};
