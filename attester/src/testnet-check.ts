// Reads the finished deployment back from the chains and compares it with what we intended.
// Needs no wallet. Fails on the first difference.
import assert from 'node:assert/strict';
import { getAddress, hexToBytes, pad, parseAbi, slice, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { pqKeyFromSeed, preparedKey, readSecretFile } from './keys.ts';
import {
  chains, coreAddress, DAILY_LIMIT, GATEWAY_PORT, indexes, keyFile, pairs, publicClient, readDeployment, THRESHOLD,
} from './testnet.ts';

const abi = parseAbi([
  'function owner() view returns (address)', 'function localDomain() view returns (uint32)',
  'function defaultIsm() view returns (address)', 'function defaultHook() view returns (address)', 'function paused() view returns (bool)',
  'function interchainSecurityModule() view returns (address)', 'function mailbox() view returns (address)',
  'function routers(uint32) view returns (bytes32)', 'function domains() view returns (uint32[])',
  'function wrappedToken() view returns (address)', 'function totalSupply() view returns (uint256)',
  'function modulesAndThreshold(bytes) view returns (address[], uint8)', 'function validatorsAndThreshold(bytes) view returns (address[], uint8)',
  'function maxCapacity() view returns (uint256)', 'function DURATION() view returns (uint256)', 'function recipient() view returns (address)',
  'function preparedKeys() view returns (address[])', 'function threshold() view returns (uint256)',
  'function originDomain() view returns (uint32)', 'function originMailbox() view returns (bytes32)',
  'function deploymentId() view returns (bytes32)', 'function urls() view returns (string[])',
]);
const d = readDeployment();
const same = (a: string, b: string, label: string) => assert.equal(a.toLowerCase(), b.toLowerCase(), label);

for (const [origin, destination] of pairs) {
  const client = publicClient(destination);
  const read = (address: Address, functionName: string, args: unknown[] = []): Promise<any> =>
    client.readContract({ address, abi, functionName, args } as any);
  const mailbox = coreAddress(destination, 'mailbox');
  const router = d.routers[destination];

  assert.equal(await read(mailbox, 'localDomain'), chains[destination].domain);
  same(await read(mailbox, 'owner'), d.deployer, 'mailbox owner');
  same(await read(mailbox, 'defaultHook'), coreAddress(destination, 'merkleTreeHook'), 'default hook');
  assert.equal(await read(await read(mailbox, 'defaultIsm'), 'paused'), true, 'the default security module must be paused');

  same(await read(router, 'mailbox'), mailbox, 'router mailbox');
  same(await read(router, 'owner'), d.deployer, 'router owner');
  assert.deepEqual(await read(router, 'domains'), [chains[origin].domain], 'only the other chain may be enrolled');
  same(await read(router, 'routers', [chains[origin].domain]), pad(d.routers[origin]), 'enrolled router');
  if (destination === 'sepolia') same(await read(router, 'wrappedToken'), d.token, 'collateral token');

  // Mailbox and router are upgradeable, so whoever owns the proxy admin controls them
  for (const proxy of [mailbox, router]) {
    const slot = await client.getStorageAt({ address: proxy, slot: '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103' }); // EIP-1967 admin
    same(await read(slice(slot!, 12), 'owner'), d.deployer, 'proxy admin owner');
  }

  // Four checks, all required
  const [modules, required] = await read(await read(router, 'interchainSecurityModule'), 'modulesAndThreshold', ['0x']) as [Address[], number];
  assert.deepEqual([modules.length, required], [4, 4]);
  const pq = d.routes[origin].ism;
  const rest = modules.filter((m) => getAddress(m) !== getAddress(pq));
  assert.equal(rest.length, 3, 'PQ module is missing');
  const kinds = new Set<string>();
  for (const module of rest) {
    const attempt = async <T>(p: Promise<T>) => p.catch(() => undefined);
    const multisig = await attempt(read(module, 'validatorsAndThreshold', ['0x']));
    if (multisig) {
      const expected = indexes.map((i) => privateKeyToAccount(readSecretFile(keyFile('ecdsa', origin, i))).address);
      assert.deepEqual([[...multisig[0]].sort(), multisig[1]], [expected.sort(), THRESHOLD]);
      kinds.add('classical multisig');
    } else if (await attempt(read(module, 'DURATION'))) {
      assert.equal(await read(module, 'DURATION'), 86_400n);
      const capacity = await read(module, 'maxCapacity') as bigint;
      assert.ok(capacity <= DAILY_LIMIT && DAILY_LIMIT - capacity < 86_400n, 'daily limit'); // rounded down to tokens per second
      same(await read(module, 'recipient'), router, 'limited recipient');
      same(await read(module, 'owner'), d.deployer, 'limit owner');
      kinds.add('daily limit');
    } else {
      assert.equal(await read(module, 'paused'), false);
      same(await read(module, 'owner'), d.deployer, 'pause owner');
      kinds.add('pause');
    }
  }
  assert.equal(kinds.size, 3, `found only ${[...kinds].join(', ')}`);

  // The PQ module: right keys, right route
  const route = d.routes[origin];
  assert.equal(await read(pq, 'threshold'), BigInt(THRESHOLD));
  assert.equal(await read(pq, 'originDomain'), chains[origin].domain);
  same(await read(pq, 'originMailbox'), pad(coreAddress(origin, 'mailbox')), 'PQ origin mailbox');
  same(await read(pq, 'deploymentId'), route.deploymentId, 'deployment id');
  assert.deepEqual(await read(pq, 'urls'), [`http://127.0.0.1:${GATEWAY_PORT}/`]);
  const keys = await read(pq, 'preparedKeys') as Address[];
  assert.equal(keys.length, indexes.length);
  for (const i of indexes) {
    const expected = preparedKey(pqKeyFromSeed(hexToBytes(readSecretFile(keyFile('pq', origin, i)))).publicKey);
    assert.equal(await client.getCode({ address: keys[i]! }), expected, `PQ key ${i}`);
  }
  console.log(`PASS  ${chains[origin].displayName} -> ${chains[destination].displayName}: 4 of 4 checks, keys, limits, owners and addresses match`);
}
