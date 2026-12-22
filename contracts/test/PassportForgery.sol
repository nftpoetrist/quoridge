// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

// What an attacker could deploy to fake a transfer passport: a recipient that names its own
// security module, which accepts every message and reports made-up checks. Used only by
// web/test/transfer.ts on local forks. None of this is part of the bridge.

/// Reports one validator, the attacker, with a threshold of one.
contract FakeMultisig {
    address[] internal validators;

    constructor(address signer) {
        validators.push(signer);
    }

    function moduleType() external pure returns (uint8) {
        return 5; // MESSAGE_ID_MULTISIG
    }

    function validatorsAndThreshold(bytes calldata) external view returns (address[] memory, uint8) {
        return (validators, 1);
    }
}

/// Reports the real prepared keys, but bytes of its own choosing as the attestation.
contract FakePqModule {
    bytes internal signed;
    address[] internal keys;

    constructor(bytes memory signed_, address[] memory keys_) {
        signed = signed_;
        keys = keys_;
    }

    function moduleType() external pure returns (uint8) {
        return 7; // CCIP_READ
    }

    function attestation(uint32, bytes32) external view returns (bytes memory) {
        return signed;
    }

    function preparedKeys() external view returns (address[] memory) {
        return keys;
    }

    function threshold() external pure returns (uint256) {
        return 2;
    }
}

/// Stands in for the daily limit and the emergency stop.
contract FakeNullModule {
    function moduleType() external pure returns (uint8) {
        return 6; // NULL
    }
}

/// Requires all of its modules, on paper, and accepts every message.
contract FakeAggregation {
    address[] internal modules;

    constructor(address[] memory modules_) {
        modules = modules_;
    }

    function moduleType() external pure returns (uint8) {
        return 2; // AGGREGATION
    }

    function modulesAndThreshold(bytes calldata) external view returns (address[] memory, uint8) {
        return (modules, uint8(modules.length));
    }

    function verify(bytes calldata, bytes calldata) external pure returns (bool) {
        return true;
    }
}

/// A recipient that chooses the security module above and accepts what it is given.
contract FakeRecipient {
    address public interchainSecurityModule;

    constructor(address ism) {
        interchainSecurityModule = ism;
    }

    function handle(uint32, bytes32, bytes calldata) external payable {}
}
