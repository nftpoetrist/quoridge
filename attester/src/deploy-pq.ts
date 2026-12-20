import { readFileSync } from 'node:fs';
import {
  concatHex, createPublicClient, createWalletClient, encodeDeployData, http, numberToHex, pad, size,
  type Abi, type Address, type Hex, type PrivateKeyAccount,
} from 'viem';
import type { Route } from './attestation.ts';
import { preparedKey } from './keys.ts';

const contracts = new URL('../../contracts/', import.meta.url);

export function artifact(name: string): { abi: Abi; bytecode: Hex } {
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
  const transport = http(d.rpcUrl, { retryCount: 5, retryDelay: 1000 });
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
    // Public RPCs can answer from a node that has not seen the block yet, so absence is retried.
    let code = await client.getCode({ address });
    for (let i = 0; !code && i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      code = await client.getCode({ address });
    }
    if (code !== runtime) throw new Error(`Unexpected code at ${address}`);
    return address;
  }

  const helperHex = readFileSync(new URL('lib/evm-ml-dsa-verifier/helpers/f1600_170.hex', contracts), 'utf8').trim();
  const helper = await deployCode(`0x${helperHex.replace(/^0x/, '')}`);
  const verifier = await deployed(
    await wallet.deployContract({ chain: null, ...artifact('MLDSA44Verifier'), args: [helper] }),
  );
  const keys: Address[] = [];
  for (const publicKey of d.publicKeys) keys.push(await deployCode(preparedKey(publicKey)));

  const data = encodeDeployData({
    ...artifact('QuoridgePqIsm'),
    args: [
      verifier, keys, BigInt(d.threshold), d.route.originDomain, pad(d.route.originMailbox),
      d.route.deploymentId, d.owner, [d.gatewayUrl],
    ],
  });
  // The constructor reads the key contracts. A public RPC can estimate on a node that is one
  // block behind and does not have the last key yet, so a failed estimate is retried.
  let gas: bigint | undefined;
  for (let i = 0; gas === undefined; i++) {
    try {
      gas = await client.estimateGas({ account: d.account.address, data });
    } catch (error) {
      if (i === 10) throw new Error(`Cannot deploy the PQ module: ${(error as Error).message.slice(-300)}`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  const ism = await deployed(await wallet.sendTransaction({ chain: null, data, gas: (gas * 12n) / 10n }));
  return { ism, gasUsed };
}
