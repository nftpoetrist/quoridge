import { keccak256, parseAbi, size, slice, type Hex } from 'viem';

export const dispatchAbi = parseAbi([
  'event Dispatch(address indexed sender, uint32 indexed destination, bytes32 indexed recipient, bytes message)',
]);

export interface ParsedMessage {
  id: Hex;
  origin: number;
  sender: Hex;
  destination: number;
  recipient: Hex;
}

/** Reads the header of a Hyperlane message. Layout: hyperlane core, libs/Message.sol. */
export function parseMessage(message: Hex): ParsedMessage {
  if (size(message) < 77) throw new Error('Message is too short');
  return {
    id: keccak256(message),
    origin: Number(slice(message, 5, 9)),
    sender: slice(message, 9, 41),
    destination: Number(slice(message, 41, 45)),
    recipient: slice(message, 45, 77),
  };
}
