// Creates fresh signer keys, deploys the PQ security module to both local chains and
// writes the token route config. Called by scripts/local-deploy.sh.
import { rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { bytesToHex, hexToBytes, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { deployPqIsm } from '../src/deploy-pq.ts';
import { createSecretFile, pqKeyFromSeed, readSecretFile } from '../src/keys.ts';
import { chains, coreAddress, deploymentFile, dev, GATEWAY_PORT, keyFile, pairs, root, SIGNERS, THRESHOLD, type LocalDeployment } from './local.ts';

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
writeFileSync(deploymentFile, JSON.stringify({ routes: Object.fromEntries(entries) } as LocalDeployment, null, 2));

// All four checks must pass. 60.48 tokens per day keeps the limit easy to reach in tests.
const security = (origin: keyof typeof chains) => `
  interchainSecurityModule:
    type: staticAggregationIsm
    threshold: 4
    modules:
      - type: messageIdMultisigIsm
        threshold: ${THRESHOLD}
        validators: [${indexes.map((i) => `'${privateKeyToAccount(readSecretFile(keyFile('ecdsa', origin, i))).address}'`).join(', ')}]
      - '${Object.fromEntries(entries)[origin]!.ism}'
      - type: rateLimitedIsm
        maxCapacity: '60480000000000000000'
        owner: '${dev.address}'
      - type: pausableIsm
        owner: '${dev.address}'
        paused: false`;
writeFileSync(
  `${root}hyperlane/registry/deployments/warp_routes/tUSD/local-deploy.yaml`,
  `localsepolia:
  type: collateral
  token: '${token}'
  owner: '${dev.address}'${security('localqms')}
localqms:
  type: synthetic
  name: Quoridge Test USD
  symbol: qtUSD
  decimals: 18
  owner: '${dev.address}'${security('localsepolia')}
`,
);
