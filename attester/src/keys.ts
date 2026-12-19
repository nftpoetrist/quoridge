import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { bytesToHex, hexToBytes, type Hex } from 'viem';

const PREPARE = fileURLToPath(new URL('../../contracts/lib/evm-ml-dsa-verifier/prepare/prepare.py', import.meta.url));

export interface PqKey {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

/**
 * Keys are always derived from their 32-byte seed. That is the only complete defence
 * against degenerate, forgeable keys (evm-ml-dsa-verifier SAFETY.md section 3.1).
 */
export function pqKeyFromSeed(seed: Uint8Array): PqKey {
  if (seed.length !== 32) throw new Error('An ML-DSA seed must be 32 bytes');
  return ml_dsa44.keygen(seed);
}

/** Writes a new random 32-byte secret, readable only by the current user. Never overwrites. */
export function createSecretFile(path: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, bytesToHex(randomBytes(32)), { mode: 0o600, flag: 'wx' });
}

export function readSecretFile(path: string): Hex {
  const value = readFileSync(path, 'utf8').trim();
  if (!/^0x[0-9a-f]{64}$/i.test(value)) throw new Error(`${path} does not hold a 32-byte hex secret`);
  return value as Hex;
}

/** The expanded public key that the onchain verifier reads from contract code. */
export function preparedKey(publicKey: Uint8Array): Hex {
  const out = execFileSync('python3', ['-I', PREPARE], { input: bytesToHex(publicKey), encoding: 'utf8' });
  const blob = `0x${out.trim()}` as Hex;
  if (hexToBytes(blob).length !== 20545) throw new Error('Unexpected prepared key size');
  return blob;
}
