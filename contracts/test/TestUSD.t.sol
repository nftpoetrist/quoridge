// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TestUSD} from "../src/TestUSD.sol";

contract TestUSDTest is Test {
    TestUSD token;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        token = new TestUSD();
    }

    function test_startsWithNoSupply() public view {
        assertEq(token.totalSupply(), 0);
    }

    function test_claimMintsFixedAmount() public {
        vm.prank(alice);
        token.claim();
        assertEq(token.balanceOf(alice), 100e18);
        assertEq(token.totalSupply(), 100e18);
    }

    function test_secondClaimRevertsUntilCooldownEnds() public {
        vm.startPrank(alice);
        token.claim();
        uint256 availableAt = token.nextClaimAt(alice);

        vm.warp(availableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(TestUSD.ClaimTooSoon.selector, availableAt));
        token.claim();

        vm.warp(availableAt);
        token.claim();
        assertEq(token.balanceOf(alice), 200e18);
    }

    function test_cooldownIsPerAccount() public {
        vm.prank(alice);
        token.claim();
        vm.prank(bob);
        token.claim();
        assertEq(token.balanceOf(bob), 100e18);
    }
}
