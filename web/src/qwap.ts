// Qwap, the exchange on QMS Testnet, and the tokens that have deep pools there. Quoridge has no contract of its own
// for swaps: the wallet calls Qwap's router directly. Its verified source was compared with Uniswap V2 on 25 December
// 2026 and differs only in names; the router's getter for the wrapped coin is WQMS() instead of WETH(). See docs/SWAP.md.
import { encodePacked, getContractAddress, keccak256, parseAbi, type Address, type Hex } from 'viem';

export const ROUTER: Address = '0x59Ca63b6C1e0B42377edB27d93AA9c1a211f1cb1';
export const FACTORY: Address = '0x2654735749D263ae355565a448d75c7D4184646b';
/** The coin in token form. The router wraps and unwraps by itself, so nobody has to hold it. */
export const WQMS: Address = '0x9AA510295aC664A3d5A3182a3eFe959DE2B12c34';
/**
 * The hash of the router's code. The addresses of the factory and of WQMS are written inside that code, so it covers them
 * too. After a testnet reset something else could stand at this address, and it must never be given an approval.
 */
export const ROUTER_CODE: Hex = '0xf59ebf52e2f2f6dfa03b702a6a1c18f2da5f189aabdab535508bcd185ab7cccf';
/** The hash of the code a pool is created with. It fixes the address of every pool, as in the router's own library. */
const POOL_CODE: Hex = '0xf576d019eccf77c6378971c45f2eb310ab15c2d6a950ee0fcfe8dccec9084758';

export type TokenId = 'QMS' | 'USDC' | 'USDT' | 'WETH' | 'WBTC';
interface Token { address: Address; decimals: number }
// All but QMS are test tokens of Qwap, not of the companies behind the names.
/** Always known by address, never by name: anybody can create a token called USDC. The address of QMS is WQMS, which stands for it in a pool. */
export const tokens: Record<TokenId, Token> = {
  QMS: { address: WQMS, decimals: 18 },
  USDC: { address: '0xDd4D61DF875cc613E1372c78827a5F4C2741bf11', decimals: 6 },
  USDT: { address: '0x5D1386fC130143F92511bC2D18124D3E414ed429', decimals: 6 },
  WETH: { address: '0x43D7c8434A5290a32C8725224870ad6f85132a31', decimals: 18 },
  WBTC: { address: '0x5eBfE302200a5b22E182a5C0D10444Fe44b2A678', decimals: 8 },
};
export const tokenIds = Object.keys(tokens) as TokenId[];
/** The coin is sold and bought as the value of the transaction; everything else is a token that needs an approval. */
export const isNative = (id: TokenId) => id === 'QMS';

export interface Pool { address: Address; /** In the order of the contract, which sorts by address. */ tokens: readonly [TokenId, TokenId] }
/** The pool of every two tokens. */
export const pools: Pool[] = tokenIds.flatMap((a, i) => tokenIds.slice(i + 1).map((b) => {
  const pair = BigInt(tokens[a].address) < BigInt(tokens[b].address) ? [a, b] as const : [b, a] as const;
  const salt = keccak256(encodePacked(['address', 'address'], [tokens[pair[0]].address, tokens[pair[1]].address]));
  return { address: getContractAddress({ opcode: 'CREATE2', from: FACTORY, salt, bytecodeHash: POOL_CODE }), tokens: pair };
}));

export const poolAbi = parseAbi(['function getReserves() view returns (uint112, uint112, uint32)']);
export const routerAbi = parseAbi([
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[])',
  'function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[])',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[])',
]);
export const wqmsAbi = parseAbi(['event Withdrawal(address indexed src, uint256 wad)']);
