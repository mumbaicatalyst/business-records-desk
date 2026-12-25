#!/usr/bin/env node
/**
 * Authenticated AES-256-GCM encryption/decryption for backup files.
 * Never deletes or overwrites source files. Always writes to a new output path.
 *
 * Usage:
 *   MUMBAI_BACKUP_PASSPHRASE=... node scripts/encrypted-backup.mjs encrypt <input.zip> <output.enc>
 *   MUMBAI_BACKUP_PASSPHRASE=... node scripts/encrypted-backup.mjs decrypt <input.enc> <output.zip>
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const MAGIC = Buffer.from("MCABK1"); // 6 bytes
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };

function requirePassphrase() {
  const passphrase = process.env.MUMBAI_BACKUP_PASSPHRASE;
  if (!passphrase || passphrase.length < 12) {
    throw new Error("Set MUMBAI_BACKUP_PASSPHRASE (at least 12 characters).");
  }
  return passphrase;
}

export function encryptBuffer(plaintext, passphrase) {
  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const key = scryptSync(passphrase, salt, KEY_LEN, SCRYPT_PARAMS);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, salt, iv, tag, ciphertext]);
}

export function decryptBuffer(blob, passphrase) {
  const headerLen = MAGIC.length + SALT_LEN + IV_LEN + TAG_LEN;
  if (blob.length < headerLen || !blob.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("Invalid encrypted backup format.");
  }
  let offset = MAGIC.length;
  const salt = blob.subarray(offset, offset + SALT_LEN);
  offset += SALT_LEN;
  const iv = blob.subarray(offset, offset + IV_LEN);
  offset += IV_LEN;
  const tag = blob.subarray(offset, offset + TAG_LEN);
  offset += TAG_LEN;
  const ciphertext = blob.subarray(offset);
  const key = scryptSync(passphrase, salt, KEY_LEN, SCRYPT_PARAMS);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function main() {
  const [mode, inputArg, outputArg] = process.argv.slice(2);
  if (!["encrypt", "decrypt"].includes(mode) || !inputArg || !outputArg) {
    console.error(
      "Usage: node scripts/encrypted-backup.mjs <encrypt|decrypt> <input-file> <new-output-file>",
    );
    process.exit(1);
  }
  const inputPath = resolve(inputArg);
  const outputPath = resolve(outputArg);
  if (!existsSync(inputPath)) throw new Error(`Input file not found: ${inputPath}`);
  if (existsSync(outputPath)) {
    throw new Error(`Refusing to overwrite existing output file: ${outputPath}`);
  }
  const passphrase = requirePassphrase();
  const data = readFileSync(inputPath);
  const result = mode === "encrypt" ? encryptBuffer(data, passphrase) : decryptBuffer(data, passphrase);
  writeFileSync(outputPath, result, { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ ok: true, mode, output: outputPath, bytes: result.length }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
