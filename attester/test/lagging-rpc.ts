// Deploys the PQ module through an RPC whose first estimates come from a node that is behind,
// as happened on Sepolia. Needs an Anvil chain: node attester/test/lagging-rpc.ts <url> <chain id>
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { hexToBytes, pad } from 'viem';
import { artifact, deployPqIsm } from '../src/deploy-pq.ts';
import { pqKeyFromSeed } from '../src/keys.ts';
import { dev } from './local.ts';

const [url, chainId] = process.argv.slice(2);
const start = artifact('QuoridgePqIsm').bytecode.slice(0, 2000);
let refused = 0;
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks).toString();
  const { id, method } = JSON.parse(body);
  res.setHeader('content-type', 'application/json');
  if (method === 'eth_estimateGas' && body.includes(start) && refused < 2) {
    refused++;
    res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 3, message: 'execution reverted', data: `0x5a4d795c${'0'.repeat(64)}` } }));
  } else res.end(await (await fetch(url!, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).text());
});
await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
const { ism } = await deployPqIsm({
  rpcUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, account: dev, threshold: 2, owner: dev.address,
  route: { deploymentId: pad('0x01'), originDomain: 1, originMailbox: dev.address, destinationDomain: Number(chainId) },
  publicKeys: [1, 2, 3].map((n) => pqKeyFromSeed(hexToBytes(pad(`0x0${n}`))).publicKey), gatewayUrl: 'http://127.0.0.1:1/',
});
assert.equal(refused, 2);
server.closeAllConnections();
server.close();
console.log(`PASS  deployed ${ism} after two refused estimates`);
