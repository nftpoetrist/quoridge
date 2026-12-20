// Checks that a lying, lagging or dead RPC can neither make a signer sign a forged message nor
// stop it. Runs against fake RPCs, needs no chain: node attester/test/rpc-quorum.ts
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { concatHex, encodeAbiParameters, encodeEventTopics, keccak256, numberToHex, pad, toHex, type Hex } from 'viem';
import { dispatchAbi } from '../src/message.ts';
import { startSigner, type SignerPath } from '../src/signer.ts';

const mailbox = pad('0x11', { size: 20 }), from = pad('0x22', { size: 20 }), to = pad('0x33', { size: 20 });
const from2 = pad('0x44', { size: 20 }), to2 = pad('0x55', { size: 20 });
const message = (nonce: number, sender: Hex = from, recipient: Hex = to) =>
  concatHex(['0x03', numberToHex(nonce, { size: 4 }), numberToHex(7, { size: 4 }), pad(sender), numberToHex(8, { size: 4 }), pad(recipient), '0x1234']);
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
const path: SignerPath = { originRouter: from, destinationRouter: to, startBlock: 1n };
const path2: SignerPath = { originRouter: from2, destinationRouter: to2, startBlock: 10n };
/** Starts one signer and returns which of the messages it signed. */
async function run(states: Fake[], messages: Hex[], paths: SignerPath[] = [path], step?: () => void, p = port++): Promise<boolean[]> {
  const signer = await startSigner({
    route: { deploymentId: pad('0x01'), originDomain: 7, originMailbox: mailbox, destinationDomain: 8 },
    rpcUrls: await Promise.all(states.map(fake)), finality: 8, seed: pad('0x05'), paths,
    dataDir: join(dir, String(p)), port: p, pollMs: 50, maxLogRange: 99n,
  });
  const has = async (m: Hex) => (await fetch(`http://127.0.0.1:${p}/attestations/${keccak256(m)}`)).ok;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await wait(1500);
  if (step) { step(); await wait(1500); }
  const result = await Promise.all(messages.map(has));
  await signer.stop();
  return result;
}
async function signed(states: Fake[], step?: () => void): Promise<{ real: boolean; forged: boolean }> {
  const [isReal, isForged] = await run(states, [real, forged], [path], step);
  return { real: isReal!, forged: isForged! };
}
const honest = (): Fake => ({ head: 30, messages: [{ block: 20, message: real }] });
const check = async (label: string, states: Fake[], expected: { real: boolean; forged: boolean }, step?: () => void) => {
  assert.deepEqual(await signed(states, step), expected, label);
  console.log(`PASS  ${label}`);
};

const lie = [{ block: 20, message: real }, { block: 21, message: forged }];
const second = message(2, from2, to2), crossed = message(3, from, to2);
const all = (): Fake => ({ head: 30, messages: [{ block: 20, message: real }, { block: 21, message: crossed }, { block: 22, message: second }] });
/** A route added later: its messages from before the signer knew about it must still be signed. */
async function addedRoute(legacy: boolean): Promise<void> {
  const p = port++;
  if (legacy) { // what a signer from before there were several routes left behind
    mkdirSync(join(dir, String(p)), { recursive: true });
    writeFileSync(join(dir, String(p), 'state.json'), JSON.stringify({ nextBlock: '31', signatures: {} }));
  } else {
    assert.deepEqual(await run([{ ...all(), messages: [{ block: 20, message: real }] }], [real, second], [path], undefined, p), [true, false]);
  }
  assert.deepEqual(await run([all()], [real, second, crossed], [path, path2], undefined, p), [true, true, false]);
}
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
    (async () => {
      assert.deepEqual(await run([all(), all(), all()], [real, second, crossed], [path, path2]), [true, true, false]);
      console.log('PASS  two routes: both are signed, a message from one to the other is not');
    })(),
    addedRoute(false).then(() => console.log('PASS  a route added later: its earlier messages are signed')),
    addedRoute(true).then(() => console.log('PASS  a route added to a signer state from the first version: earlier messages are signed')),
  ]);
  console.log('All checks passed.');
} finally {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  rmSync(dir, { recursive: true, force: true });
}
