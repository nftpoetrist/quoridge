// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {Test, console} from "forge-std/Test.sol";
import {MLDSA44Verifier} from "evm-ml-dsa-verifier/MLDSA44Verifier.sol";
import {ICcipReadIsm} from "@hyperlane-xyz/core/interfaces/isms/ICcipReadIsm.sol";
import {QuoridgePqIsm, IPqAttestationGateway} from "../src/QuoridgePqIsm.sol";

/// Uses real ML-DSA-44 signatures from attester/test/make-fixture.ts.
contract QuoridgePqIsmTest is Test {
    MLDSA44Verifier verifier;
    QuoridgePqIsm ism;
    string json;
    bytes message;
    bytes[] sigs;
    address[] keys; // three signers
    address outsiderKey;
    string[] urls;
    address owner = makeAddr("owner");

    function setUp() public {
        json = vm.readFile("test/fixtures/pq.json");
        address helper = makeAddr("keccak helper");
        vm.etch(helper, vm.parseBytes(vm.trim(vm.readFile("lib/evm-ml-dsa-verifier/helpers/f1600_170.hex"))));
        verifier = new MLDSA44Verifier(helper);

        bytes[] memory blobs = vm.parseJsonBytesArray(json, ".preparedKeys");
        for (uint256 i = 0; i < 4; i++) {
            address key = address(uint160(0xA000 + i));
            vm.etch(key, blobs[i]);
            if (i < 3) keys.push(key);
            else outsiderKey = key;
        }
        sigs = vm.parseJsonBytesArray(json, ".signatures");
        message = vm.parseJsonBytes(json, ".message");
        urls.push("http://localhost/attestations");
        ism = deploy(keys, 2);
    }

    function deploy(address[] memory k, uint256 threshold) internal returns (QuoridgePqIsm) {
        return new QuoridgePqIsm(
            verifier,
            k,
            threshold,
            uint32(vm.parseJsonUint(json, ".originDomain")),
            bytes32(uint256(uint160(vm.parseJsonAddress(json, ".originMailbox")))),
            vm.parseJsonBytes32(json, ".deploymentId"),
            owner,
            urls
        );
    }

    function meta(uint256 a, bytes memory sa, uint256 b, bytes memory sb) internal pure returns (bytes memory) {
        uint256[] memory idx = new uint256[](2);
        (idx[0], idx[1]) = (a, b);
        bytes[] memory s = new bytes[](2);
        (s[0], s[1]) = (sa, sb);
        return abi.encode(idx, s);
    }

    function test_signedBytesMatchTheSigner() public view {
        assertEq(ism.attestation(19480, keccak256(message)), vm.parseJsonBytes(json, ".attestation"));
    }

    function test_acceptsAnyTwoOfThree() public view {
        bytes memory m01 = meta(0, sigs[0], 1, sigs[1]);
        uint256 gasBefore = gasleft();
        assertTrue(ism.verify(m01, message));
        console.log("gas for two ML-DSA-44 attestations:", gasBefore - gasleft());
        assertTrue(ism.verify(meta(0, sigs[0], 2, sigs[2]), message));
        assertTrue(ism.verify(meta(1, sigs[1], 2, sigs[2]), message));
    }

    function test_rejectsOneAttestation() public {
        uint256[] memory idx = new uint256[](1);
        bytes[] memory s = new bytes[](1);
        s[0] = sigs[0];
        vm.expectRevert(QuoridgePqIsm.WrongAttestationCount.selector);
        ism.verify(abi.encode(idx, s), message);
    }

    function test_rejectsMismatchedCounts() public {
        uint256[] memory idx = new uint256[](2);
        idx[1] = 1;
        vm.expectRevert(QuoridgePqIsm.WrongAttestationCount.selector);
        ism.verify(abi.encode(idx, new bytes[](1)), message);
    }

    function test_rejectsSameSignerTwice() public {
        vm.expectRevert(QuoridgePqIsm.SignersNotAscending.selector);
        ism.verify(meta(0, sigs[0], 0, sigs[0]), message);
    }

    function test_rejectsDescendingSigners() public {
        vm.expectRevert(QuoridgePqIsm.SignersNotAscending.selector);
        ism.verify(meta(1, sigs[1], 0, sigs[0]), message);
    }

    function test_rejectsUnknownSigner() public {
        vm.expectRevert(abi.encodeWithSelector(QuoridgePqIsm.UnknownSigner.selector, 3));
        ism.verify(meta(0, sigs[0], 3, sigs[3]), message);
    }

    function test_rejectsOutsiderSignature() public {
        expectInvalid(1);
        ism.verify(meta(0, sigs[0], 1, sigs[3]), message);
    }

    function test_rejectsTamperedMessage() public {
        expectInvalid(0);
        ism.verify(meta(0, sigs[0], 1, sigs[1]), vm.parseJsonBytes(json, ".tamperedMessage"));
    }

    function test_rejectsWrongOrigin() public {
        vm.expectRevert(abi.encodeWithSelector(QuoridgePqIsm.WrongOrigin.selector, 1));
        ism.verify(meta(0, sigs[0], 1, sigs[1]), vm.parseJsonBytes(json, ".wrongOriginMessage"));
    }

    function test_rejectsAttestationFromBeforeAReset() public {
        expectInvalid(1);
        ism.verify(meta(0, sigs[0], 1, vm.parseJsonBytes(json, ".otherDeploymentSignature")), message);
    }

    function test_rejectsAttestationForAnotherMailbox() public {
        expectInvalid(1);
        ism.verify(meta(0, sigs[0], 1, vm.parseJsonBytes(json, ".otherMailboxSignature")), message);
    }

    /// forge-config: default.fuzz.runs = 64
    function testFuzz_rejectsAnyFlippedBit(uint256 position, uint8 bit) public {
        bytes memory bad = sigs[1];
        position = bound(position, 0, bad.length - 1);
        bad[position] = bytes1(uint8(bad[position]) ^ uint8(1 << (bit % 8)));
        vm.expectRevert();
        ism.verify(meta(0, sigs[0], 1, bad), message);
    }

    function test_rejectsEmptyMetadata() public {
        vm.expectRevert();
        ism.verify("", message);
    }

    function test_constructorRejectsUnsafeSettings() public {
        vm.expectRevert(QuoridgePqIsm.InvalidThreshold.selector);
        this.deployExternal(keys, 0);
        vm.expectRevert(QuoridgePqIsm.InvalidThreshold.selector);
        this.deployExternal(keys, 4);

        address[] memory bad = keys;
        bad[2] = makeAddr("no code");
        vm.expectRevert(abi.encodeWithSelector(QuoridgePqIsm.InvalidPreparedKey.selector, bad[2]));
        this.deployExternal(bad, 2);

        address copy = makeAddr("copy of key 0");
        vm.etch(copy, keys[0].code);
        bad[2] = copy;
        vm.expectRevert(abi.encodeWithSelector(QuoridgePqIsm.DuplicateKey.selector, copy));
        this.deployExternal(bad, 2);
    }

    function deployExternal(address[] memory k, uint256 threshold) external returns (QuoridgePqIsm) {
        return deploy(k, threshold);
    }

    function test_lookupAsksTheGatewayForTheMessage() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                ICcipReadIsm.OffchainLookup.selector,
                address(ism),
                urls,
                abi.encodeCall(IPqAttestationGateway.getAttestations, (message)),
                ism.verify.selector,
                message
            )
        );
        ism.getOffchainVerifyInfo(message);
    }

    function test_onlyOwnerChangesUrls() public {
        assertEq(ism.owner(), owner);
        vm.expectRevert("Ownable: caller is not the owner");
        ism.setUrls(urls);
        vm.prank(owner);
        ism.setUrls(urls);
    }

    function expectInvalid(uint256 index) internal {
        vm.expectRevert(abi.encodeWithSelector(QuoridgePqIsm.InvalidAttestation.selector, index));
    }
}
