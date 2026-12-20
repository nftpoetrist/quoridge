// Checks that a lying, lagging or dead RPC can neither make a signer sign a forged message nor
// stop it. Runs against fake RPCs, needs no chain: node attester/test/rpc-quorum.ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { concatHex, encodeAbiParameters, encodeEventTopics, keccak256, numberToHex, pad, toHex, type Hex } from 'viem';
import { dispatchAbi } from '../src/message.ts';
import { startSigner } from '../src/signer.ts';

const mailbox = pad('0x11', { size: 20 }), from = pad('0x22', { size: 20 }), to = pad('0x33', { size: 20 });
const message = (nonce: number) => concatHex(['0x03', numberToHex(nonce, { size: 4 }), numberToHex(7, { size: 4 }), pad(from), numberToHex(8, { size: 4 }), pad(to), '0x1234']);
const real = message(0), forged = message(1);
const hash = (n: number) => keccak256(toHex(`block ${n}`));

interface Fake { head: number; messages: { block: number; message: Hex }[]; dead?: boolean }
const servers: Server[] = [];
async function fake(state: Fake): Promise<string> {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    if (state.dead) return void res.writeHead(500).end();
    const block = (n: number) => (n <= state.head ? { number: toHex(n), hash: hash(n), timestamp: '0x1', transactions: [] } : null);
    const result = {
      eth_chainId: () => '0x7',
      eth_blockNumber: () => toHex(state.head),
      eth_getBlockByNumber: () => block(Number(params[0])),
      // Like real nodes, a node that is behind simply returns no logs.
      eth_getLogs: () => state.messages
        .filter((m) => m.block <= state.head && m.block >= Number(params[0].fromBlock) && m.block <= Number(params[0].toBlock))
        .map((m) => ({
          address: mailbox, blockNumber: toHex(m.block), blockHash: hash(m.block), transactionHash: keccak256(m.message), transactionIndex: '0x0', logIndex: '0x0', removed: false,
          topics: encodeEventTopics({ abi: dispatchAbi, args: { sender: from, destination: 8, recipient: pad(to) } }),
          data: encodeAbiParameters([{ type: 'bytes' }], [m.message]),
        })),
    }[method as string]!();
    res.setHeader('content-type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

const dir = mkdtempSync(join(tmpdir(), 'quoridge-'));
let port = 8690;
async function signed(states: Fake[], step?: () => void): Promise<{ real: boolean; forged: boolean }> {
  const p = port++;
  const signer = await startSigner({
    route: { deploymentId: pad('0x01'), originDomain: 7, originMailbox: mailbox, destinationDomain: 8 },
    rpcUrls: await Promise.all(states.map(fake)), finality: 8, seed: pad('0x05'), originRouter: from, destinationRouter: to,
    startBlock: 1n, dataDir: join(dir, String(p)), port: p, pollMs: 50, maxLogRange: 99n,
  });
  const has = async (m: Hex) => (await fetch(`http://127.0.0.1:${p}/attestations/${keccak256(m)}`)).ok;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await wait(1500);
  if (step) { step(); await wait(1500); }
  const result = { real: await has(real), forged: await has(forged) };
  await signer.stop();
  return result;
}
const honest = (): Fake => ({ head: 30, messages: [{ block: 20, message: real }] });
const check = async (label: string, states: Fake[], expected: { real: boolean; forged: boolean }, step?: () => void) => {
  assert.deepEqual(await signed(states, step), expected, label);
  console.log(`PASS  ${label}`);
};

const lie = [{ block: 20, message: real }, { block: 21, message: forged }];
const catchesUp: Fake = { head: 15, messages: [{ block: 20, message: real }] };
const late: Fake = { head: 15, messages: [{ block: 20, message: real }] };
try {
  await Promise.all([
    check('three honest RPCs: the real message is signed', [honest(), honest(), honest()], { real: true, forged: false }),
    check('one RPC invents a message: only the real one is signed', [{ head: 30, messages: lie }, honest(), honest()], { real: true, forged: false }),
    check('one RPC hides the message: it is still signed', [honest(), { head: 30, messages: [] }, honest()], { real: true, forged: false }),
    check('one RPC is down: signing continues', [honest(), { ...honest(), dead: true }, honest()], { real: true, forged: false }),
    check('one RPC claims a far higher block: nothing is signed early', [{ head: 900, messages: [{ block: 20, message: real }] }, { head: 25, messages: honest().messages }, { head: 25, messages: honest().messages }], { real: false, forged: false }),
    check('the message is not deep enough: not signed', [0, 1, 2].map(() => ({ head: 27, messages: honest().messages })), { real: false, forged: false }),
    check('two lagging RPCs do not make a signer skip a message', [honest(), catchesUp, late], { real: true, forged: false }, () => { catchesUp.head = 30; late.head = 30; }),
    check('an RPC disagreement with two left: nothing is signed', [{ head: 30, messages: lie }, honest()], { real: false, forged: false }),
  ]);
  console.log('All checks passed.');
} finally {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  rmSync(dir, { recursive: true, force: true });
}
