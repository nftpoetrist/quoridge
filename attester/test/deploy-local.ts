// Creates fresh signer keys, deploys the PQ security module to both local chains and
// writes the token route configs. Called by scripts/local-deploy.sh.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { bytesToHex, hexToBytes, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { assetIds, routeConfig, type RouteSide } from '../src/assets.ts';
import { deployPqIsm } from '../src/deploy-pq.ts';
import { createSecretFile, pqKeyFromSeed, readSecretFile } from '../src/keys.ts';
import { chains, coreAddress, deploymentFile, dev, GATEWAY_PORT, keyFile, LIMIT, pairs, root, SIGNERS, THRESHOLD, warpFile, type ChainName, type LocalDeployment } from './local.ts';

const token = process.argv[2] as Address;
const indexes = [...Array(SIGNERS).keys()];
rmSync(`${root}.local/keys`, { recursive: true, force: true }); // local test keys only
rmSync(`${root}.local/signers`, { recursive: true, force: true });

const entries = await Promise.all(
  pairs.map(async ([origin, destination]) => {
    for (const i of indexes) {
      createSecretFile(keyFile('pq', origin, i));
      createSecretFile(keyFile('ecdsa', origin, i));
    }
    const route = {
      deploymentId: bytesToHex(randomBytes(32)),
      originDomain: chains[origin].domain,
      originMailbox: coreAddress(origin, 'mailbox'),
      destinationDomain: chains[destination].domain,
    };
    const { ism, gasUsed } = await deployPqIsm({
      rpcUrl: chains[destination].rpc,
      account: dev,
      route,
      publicKeys: indexes.map((i) => pqKeyFromSeed(hexToBytes(readSecretFile(keyFile('pq', origin, i)))).publicKey),
      threshold: THRESHOLD,
      owner: dev.address,
      gatewayUrl: `http://127.0.0.1:${GATEWAY_PORT}/`,
    });
    console.log(`PQ security module on ${destination}: ${ism} (${gasUsed} gas in total)`);
    return [origin, { ...route, ism }] as const;
  }),
);
const routes = Object.fromEntries(entries) as LocalDeployment['routes'];
writeFileSync(deploymentFile, JSON.stringify({ token, routes } as LocalDeployment, null, 2));

const side = (chain: ChainName, origin: ChainName): RouteSide => ({
  chain, pqIsm: routes[origin].ism, merkleTreeHook: coreAddress(chain, 'merkleTreeHook'),
  validators: indexes.map((i) => privateKeyToAccount(readSecretFile(keyFile('ecdsa', origin, i))).address),
});
for (const id of assetIds) {
  mkdirSync(dirname(warpFile(id, 'deploy')), { recursive: true });
  writeFileSync(warpFile(id, 'deploy'), routeConfig(id, [side('localsepolia', 'localqms'), side('localqms', 'localsepolia')], {
    owner: dev.address, threshold: THRESHOLD, limit: LIMIT, token: id === 'tUSD' ? token : undefined,
  }));
}
