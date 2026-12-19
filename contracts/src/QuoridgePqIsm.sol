// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {AbstractCcipReadIsm} from "@hyperlane-xyz/core/isms/ccip-read/AbstractCcipReadIsm.sol";
import {Message} from "@hyperlane-xyz/core/libs/Message.sol";
import {IMLDSAVerifier} from "evm-ml-dsa-verifier/IMLDSAVerifier.sol";

/// @notice The offchain request a relayer makes to collect attestations.
interface IPqAttestationGateway {
    function getAttestations(bytes calldata message)
        external
        view
        returns (uint256[] memory signerIndexes, bytes[] memory signatures);
}

/// @title Requires m-of-n post-quantum (ML-DSA-44) attestations for a message.
/// @notice Use it next to a classical multisig inside an aggregation ISM, never alone:
/// the ML-DSA verifier it calls is unaudited research code.
/// @dev Covers one origin chain. The signer set, threshold and verifier never change;
/// to rotate keys, deploy a new instance and point the token route to it.
/// The owner can only change the gateway URLs, which cannot affect what is accepted.
contract QuoridgePqIsm is AbstractCcipReadIsm {
    using Message for bytes;

    bytes32 public constant ATTESTATION_TYPE = keccak256("QUORIDGE_PQ_ATTESTATION_V1");

    /// @dev Code size of a prepared ML-DSA-44 public key.
    uint256 private constant PREPARED_KEY_SIZE = 20545;

    IMLDSAVerifier public immutable verifier;
    uint256 public immutable threshold;
    uint32 public immutable originDomain;
    bytes32 public immutable originMailbox;
    /// @notice Random per deployment, so attestations made before a testnet reset
    /// are useless after it, even if all addresses and nonces repeat.
    bytes32 public immutable deploymentId;

    address[] private _preparedKeys;

    error InvalidThreshold();
    error InvalidPreparedKey(address preparedKey);
    error DuplicateKey(address preparedKey);
    error WrongOrigin(uint32 origin);
    error WrongAttestationCount();
    error SignersNotAscending();
    error UnknownSigner(uint256 signerIndex);
    error InvalidAttestation(uint256 signerIndex);

    /// @param preparedKeys_ Contracts holding the prepared public keys. The deployer must
    /// check each one against the key derived from its seed (evm-ml-dsa-verifier SAFETY.md
    /// section 3). This constructor can only check size and uniqueness.
    constructor(
        IMLDSAVerifier verifier_,
        address[] memory preparedKeys_,
        uint256 threshold_,
        uint32 originDomain_,
        bytes32 originMailbox_,
        bytes32 deploymentId_,
        address owner_,
        string[] memory urls_
    ) {
        if (threshold_ == 0 || threshold_ > preparedKeys_.length) revert InvalidThreshold();
        for (uint256 i = 0; i < preparedKeys_.length; i++) {
            address key = preparedKeys_[i];
            if (key.code.length != PREPARED_KEY_SIZE) revert InvalidPreparedKey(key);
            // Compare content, not addresses: one key deployed twice must not count twice.
            for (uint256 j = 0; j < i; j++) {
                if (preparedKeys_[j].codehash == key.codehash) revert DuplicateKey(key);
            }
        }
        verifier = verifier_;
        _preparedKeys = preparedKeys_;
        threshold = threshold_;
        originDomain = originDomain_;
        originMailbox = originMailbox_;
        deploymentId = deploymentId_;

        _transferOwnership(msg.sender);
        setUrls(urls_);
        _transferOwnership(owner_);
    }

    /// @notice Accepts a message only with exactly `threshold` valid attestations from
    /// different signers, in ascending signer order.
    /// @param metadata abi.encode(uint256[] signerIndexes, bytes[] signatures)
    function verify(bytes calldata metadata, bytes calldata message) external view returns (bool) {
        if (message.origin() != originDomain) revert WrongOrigin(message.origin());

        (uint256[] memory signerIndexes, bytes[] memory signatures) =
            abi.decode(metadata, (uint256[], bytes[]));
        if (signerIndexes.length != threshold || signatures.length != threshold) {
            revert WrongAttestationCount();
        }

        bytes memory signedData = attestation(message.destination(), message.id());
        for (uint256 i = 0; i < threshold; i++) {
            uint256 index = signerIndexes[i];
            if (i > 0 && index <= signerIndexes[i - 1]) revert SignersNotAscending();
            if (index >= _preparedKeys.length) revert UnknownSigner(index);
            if (!verifier.verify(_preparedKeys[index], signedData, signatures[i])) {
                revert InvalidAttestation(index);
            }
        }
        return true;
    }

    /// @notice The exact bytes each signer signs for a message.
    function attestation(uint32 destinationDomain, bytes32 messageId) public view returns (bytes memory) {
        return
            abi.encode(ATTESTATION_TYPE, deploymentId, originDomain, originMailbox, destinationDomain, messageId);
    }

    function preparedKeys() external view returns (address[] memory) {
        return _preparedKeys;
    }

    function _offchainLookupCalldata(bytes calldata message) internal pure override returns (bytes memory) {
        return abi.encodeCall(IPqAttestationGateway.getAttestations, (message));
    }
}
