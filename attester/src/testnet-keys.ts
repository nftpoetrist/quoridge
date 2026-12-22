// Creates the service keys: 6 classical, 6 post-quantum, 1 relayer, 1 fee keeper, 1 test user.
// Existing keys are kept. Prints addresses only.
import { existsSync } from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';
import { createSecretFile, readSecretFile } from './keys.ts';
import { feeKeyFile, indexes, keyFile, pairs, relayerKeyFile, testerKeyFile } from './testnet.ts';

const create = (path: string) => { if (!existsSync(path)) createSecretFile(path); };
const address = (path: string) => privateKeyToAccount(readSecretFile(path)).address;

for (const [origin] of pairs) for (const i of indexes) {
  create(keyFile('pq', origin, i));
  create(keyFile('ecdsa', origin, i));
  console.log(`validator ${origin} ${i}: ${address(keyFile('ecdsa', origin, i))}`);
}
create(relayerKeyFile);
create(feeKeyFile);
create(testerKeyFile);
console.log(`relayer: ${address(relayerKeyFile)}\nfee keeper: ${address(feeKeyFile)}\ntest user: ${address(testerKeyFile)}`);
