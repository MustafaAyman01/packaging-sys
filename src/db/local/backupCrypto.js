import { fail } from "./shared.js";

export const ENCRYPTED_FORMAT = "unifra-backup-enc";
const ITERATIONS = 250000;

const toB64 = (bytes) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};
const fromB64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function deriveBackupKey(passphrase, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  return { salt, key };
}

export async function encryptBackup(plain, { salt, key }) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
  return JSON.stringify({
    format: ENCRYPTED_FORMAT,
    version: 1,
    salt: toB64(salt),
    iv: toB64(iv),
    data: toB64(new Uint8Array(data)),
  });
}

export async function decryptBackup(file, passphrase) {
  try {
    const { key } = await deriveBackupKey(passphrase, fromB64(file.salt));
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64(file.iv) },
      key,
      fromB64(file.data)
    );
    return new TextDecoder().decode(plain);
  } catch {
    fail("كلمة سر النسخة غير صحيحة أو الملف تالف");
  }
}
