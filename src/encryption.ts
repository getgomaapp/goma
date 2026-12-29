import { z } from "zod";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
export const app = "predictions";
const version = 2;
const purpose = "goma/" + app + "/v" + version;

function encode(bytes: Uint8Array) {
  let result = "";
  for (let i = 0; i < bytes.length; i += 8192)
    result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(result);
}
function decode(value: string) {
  return Uint8Array.from(atob(value), (s) => s.charCodeAt(0));
}

export const envelope = z.object({
  version: z.literal(version),
  keyId: z.string().regex(/^[a-f0-9]{64}$/),
  iv: z.string(),
  ciphertext: z.string(),
});
export type Envelope = z.infer<typeof envelope>;
export const keyError =
  "暗号鍵を確認できません。データを消さずに、同じアカウントで再接続してください。";

async function fingerprint(raw: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", raw);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export async function newKey() {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return { version, app, keyId: await fingerprint(raw), material: encode(raw) };
}

export async function importKey(id: string, file: unknown) {
  const parsed = z
    .object({
      version: z.literal(version),
      app: z.literal(app),
      keyId: z.literal(id),
      material: z.string(),
    })
    .safeParse(file);
  if (!parsed.success) throw Error(keyError);
  const raw = decode(parsed.data.material);
  if (raw.length !== 32 || (await fingerprint(raw)) !== id)
    throw Error(keyError);
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

// Bind each authenticated message to one account, app, storage purpose and revision.
export class Vault {
  readonly keys = new Map<string, CryptoKey>();
  readonly account: string;
  constructor(account: string) {
    this.account = account;
  }
  private params(id: string, slot: string, iv: Uint8Array<ArrayBuffer>) {
    return {
      name: "AES-GCM",
      iv,
      tagLength: 128,
      additionalData: encoder.encode(
        JSON.stringify([purpose, this.account, id, slot]),
      ),
    };
  }
  async seal(slot: string, value: unknown): Promise<Envelope> {
    const keyId = [...this.keys.keys()].sort()[0];
    const key = this.keys.get(keyId);
    if (!key) throw Error(keyError);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      this.params(keyId, slot, iv),
      key,
      encoder.encode(JSON.stringify(value)),
    );
    return {
      version,
      keyId,
      iv: encode(iv),
      ciphertext: encode(new Uint8Array(ciphertext)),
    };
  }
  async open(slot: string, data: unknown): Promise<unknown> {
    const parsed = envelope.safeParse(data);
    if (!parsed.success) throw Error("暗号化データの形式を確認できません。");
    const { keyId, iv, ciphertext } = parsed.data;
    const key = this.keys.get(keyId);
    if (!key) throw Error(keyError);
    try {
      const nonce = decode(iv);
      if (nonce.length !== 12) throw Error();
      const bytes = await crypto.subtle.decrypt(
        this.params(keyId, slot, nonce),
        key,
        decode(ciphertext),
      );
      return JSON.parse(decoder.decode(bytes));
    } catch {
      throw Error(
        "データの復号・整合性確認に失敗しました。上書きを停止しました。",
      );
    }
  }
}
