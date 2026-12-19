import { readFileSync } from 'node:fs';
import {
  concatHex, createPublicClient, createWalletClient, http, numberToHex, pad, size,
  type Abi, type Address, type Hex, type PrivateKeyAccount,
} from 'viem';
import type { Route } from './attestation.ts';
import { preparedKey } from './keys.ts';

const contracts = new URL('../../contracts/', import.meta.url);

function artifact(name: string): { abi: Abi; bytecode: Hex } {
  const json = JSON.parse(readFileSync(new URL(`out/${name}.sol/${name}.json`, contracts), 'utf8'));
  return { abi: json.abi, bytecode: json.bytecode.object };
}

/** Init code that returns `runtime` unchanged as the contract's code. */
function rawDeploy(runtime: Hex): Hex {
  return concatHex(['0x61', numberToHex(size(runtime), { size: 2 }), '0x80600a5f395ff3', runtime]);
}

export interface PqDeployment {
  rpcUrl: string; // destination chain
  account: PrivateKeyAccount;
  route: Route;
  publicKeys: Uint8Array[];
  threshold: number;
  owner: Address;
  gatewayUrl: string;
}

/** Deploys the verifier, the prepared keys and the ISM on the destination chain. */
export async function deployPqIsm(d: PqDeployment): Promise<{ ism: Address; gasUsed: bigint }> {
  const transport = http(d.rpcUrl);
  const client = createPublicClient({ transport, pollingInterval: 250 });
  const wallet = createWalletClient({ account: d.account, transport });
  const chainId = await client.getChainId();
  if (chainId !== d.route.destinationDomain) throw new Error(`RPC serves chain ${chainId}, expected ${d.route.destinationDomain}`);

  let gasUsed = 0n;
  async function deployed(hash: Hex): Promise<Address> {
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`Deployment failed: ${hash}`);
    gasUsed += receipt.gasUsed;
    return receipt.contractAddress;
  }
  async function deployCode(runtime: Hex): Promise<Address> {
    const address = await deployed(await wallet.sendTransaction({ chain: null, data: rawDeploy(runtime) }));
    // Mandatory registration check: the code must equal the key we derived ourselves.
    if ((await client.getCode({ address })) !== runtime) throw new Error(`Unexpected code at ${address}`);
    return address;
  }

  const helperHex = readFileSync(new URL('lib/evm-ml-dsa-verifier/helpers/f1600_170.hex', contracts), 'utf8').trim();
  const helper = await deployCode(`0x${helperHex.replace(/^0x/, '')}`);
  const verifier = await deployed(
    await wallet.deployContract({ chain: null, ...artifact('MLDSA44Verifier'), args: [helper] }),
  );
  const keys: Address[] = [];
  for (const publicKey of d.publicKeys) keys.push(await deployCode(preparedKey(publicKey)));

  const ism = await deployed(
    await wallet.deployContract({
      chain: null,
      ...artifact('QuoridgePqIsm'),
      args: [
        verifier, keys, BigInt(d.threshold), d.route.originDomain, pad(d.route.originMailbox),
        d.route.deploymentId, d.owner, [d.gatewayUrl],
      ],
    }),
  );
  return { ism, gasUsed };
}
