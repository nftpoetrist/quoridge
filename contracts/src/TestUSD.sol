// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title Test token for the Quoridge testnet bridge. It has no value.
/// @notice Anyone can claim a fixed amount once per cooldown period.
/// There is no owner and no other way to mint.
contract TestUSD is ERC20 {
    uint256 public constant CLAIM_AMOUNT = 100e18;
    uint256 public constant CLAIM_COOLDOWN = 1 days;

    /// @notice Earliest time an account can claim again; zero if it never claimed.
    mapping(address account => uint256 timestamp) public nextClaimAt;

    error ClaimTooSoon(uint256 availableAt);

    constructor() ERC20("Quoridge Test USD", "tUSD") {}

    function claim() external {
        uint256 availableAt = nextClaimAt[msg.sender];
        if (block.timestamp < availableAt) revert ClaimTooSoon(availableAt);
        nextClaimAt[msg.sender] = block.timestamp + CLAIM_COOLDOWN;
        _mint(msg.sender, CLAIM_AMOUNT);
    }
}
