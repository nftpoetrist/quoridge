// Simulates one ML-DSA-44 verification on the live testnets. Sends no transaction and
// needs no wallet: the contract code is supplied with the call (state override).
import { readFileSync } from 'node:fs';
import { encodeFunctionData, pad, parseAbi, type Hex } from 'viem';

const file = (path: string) => readFileSync(new URL(`../../contracts/${path}`, import.meta.url), 'utf8');
const fixture = JSON.parse(file('test/fixtures/pq.json'));
const { deployedBytecode } = JSON.parse(file('out/MLDSA44Verifier.sol/MLDSA44Verifier.json'));
const [helper, verifier, key] = ['0xa0001', '0xa0002', '0xa0003'].map((a) => pad(a as Hex, { size: 20 })) as [Hex, Hex, Hex];

let code: string = deployedBytecode.object;
for (const { start } of Object.values(deployedBytecode.immutableReferences).flat() as { start: number }[]) {
  code = code.slice(0, 2 + start * 2) + pad(helper).slice(2) + code.slice(66 + start * 2);
}
const overrides = {
  [helper]: { code: `0x${file('lib/evm-ml-dsa-verifier/helpers/f1600_170.hex').trim().replace(/^0x/, '')}` },
  [verifier]: { code },
  [key]: { code: fixture.preparedKeys[0] },
};
const abi = parseAbi(['function verify(address,bytes,bytes) view returns (bool)']);

async function run(url: string, method: string, signature: Hex): Promise<Hex> {
  const data = encodeFunctionData({ abi, functionName: 'verify', args: [key, fixture.attestation, signature] });
  const res = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [{ to: verifier, data, gas: '0xe00000' }, 'latest', overrides] }),
  });
  const { result, error } = (await res.json()) as { result?: Hex; error?: unknown };
  if (!result) throw new Error(`${method}: ${JSON.stringify(error)}`);
  return result;
}

await Promise.all(
  Object.entries({ 'QMS Testnet': 'https://rpc.testnet.qms.finance', Sepolia: 'https://ethereum-sepolia.publicnode.com' }).map(async ([name, url]) => {
    const [valid, forged, gas] = await Promise.all([
      run(url, 'eth_call', fixture.signatures[0]),
      run(url, 'eth_call', fixture.signatures[1]),
      run(url, 'eth_estimateGas', fixture.signatures[0]),
    ]);
    console.log(`${name}: valid ${BigInt(valid) === 1n ? 'accepted' : 'REJECTED'}, wrong signer ${BigInt(forged) === 0n ? 'rejected' : 'ACCEPTED'}, ${Number(gas)} gas`);
  }),
);
