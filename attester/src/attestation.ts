import { encodeAbiParameters, hexToBytes, keccak256, pad, toHex, type Address, type Hex } from 'viem';

const ATTESTATION_TYPE = keccak256(toHex('QUORIDGE_PQ_ATTESTATION_V1'));

/** One direction of the bridge. Must match the immutables of QuoridgePqIsm. */
export interface Route {
  deploymentId: Hex;
  originDomain: number;
  originMailbox: Address;
  destinationDomain: number;
}

/** The exact bytes a signer signs. Mirrors QuoridgePqIsm.attestation(). */
export function encodeAttestation(route: Route, messageId: Hex): Uint8Array {
  return hexToBytes(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint32' }, { type: 'bytes32' }, { type: 'uint32' }, { type: 'bytes32' }],
      [ATTESTATION_TYPE, route.deploymentId, route.originDomain, pad(route.originMailbox), route.destinationDomain, messageId],
    ),
  );
}
