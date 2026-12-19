// Writes the signatures used by contracts/test/QuoridgePqIsm.t.sol.
// The seeds are public test values.
import { writeFileSync } from 'node:fs';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { bytesToHex, encodePacked, keccak256, pad, toHex, type Hex } from 'viem';
import { encodeAttestation, type Route } from '../src/attestation.ts';
import { pqKeyFromSeed, preparedKey } from '../src/keys.ts';

const keys = [1, 2, 3, 4].map((n) => pqKeyFromSeed(new Uint8Array(32).fill(n))); // the 4th is an outsider
const route: Route = {
  deploymentId: keccak256(toHex('fixture deployment')),
  originDomain: 11155111,
  originMailbox: '0x1111111111111111111111111111111111111111',
  destinationDomain: 19480,
};
const message = (amount: bigint, origin = route.originDomain): Hex =>
  encodePacked(
    ['uint8', 'uint32', 'uint32', 'bytes32', 'uint32', 'bytes32', 'bytes32', 'uint256'],
    [3, 7, origin, pad('0x22'), route.destinationDomain, pad('0x33'), pad('0x44'), amount],
  );
const sign = (key: number, msg: Hex, r: Route = route): Hex =>
  bytesToHex(ml_dsa44.sign(encodeAttestation(r, keccak256(msg)), keys[key]!.secretKey, { extraEntropy: false }));

const msg = message(100n);
const fixture = {
  ...route,
  message: msg,
  tamperedMessage: message(1000n),
  wrongOriginMessage: message(100n, 1),
  attestation: bytesToHex(encodeAttestation(route, keccak256(msg))),
  preparedKeys: keys.map((k) => preparedKey(k.publicKey)),
  signatures: keys.map((_, i) => sign(i, msg)),
  otherDeploymentSignature: sign(1, msg, { ...route, deploymentId: keccak256(toHex('before reset')) }),
  otherMailboxSignature: sign(1, msg, { ...route, originMailbox: '0x9999999999999999999999999999999999999999' }),
};
writeFileSync(new URL('../../contracts/test/fixtures/pq.json', import.meta.url), JSON.stringify(fixture, null, 2) + '\n');
