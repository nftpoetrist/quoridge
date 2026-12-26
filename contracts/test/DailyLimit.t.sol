// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {Test} from "forge-std/Test.sol";
import {RateLimited} from "@hyperlane-xyz/core/libs/RateLimited.sol";
import {RateLimitedHook} from "@hyperlane-xyz/core/hooks/warp-route/RateLimitedHook.sol";
import {RateLimitedIsm} from "@hyperlane-xyz/core/isms/warp-route/RateLimitedIsm.sol";
import {Message} from "@hyperlane-xyz/core/libs/Message.sol";
import {TokenMessage} from "@hyperlane-xyz/core/token/libs/TokenMessage.sol";

/// The two questions the limits ask the Mailbox. The real Mailbox is used in attester/test/limits.ts.
contract FakeMailbox {
    uint32 public constant localDomain = 1;
    bytes32 public latestDispatchedId;
    mapping(bytes32 => uint48) public processedAt;

    function dispatch(RateLimitedHook hook, bytes calldata message) external {
        latestDispatchedId = keccak256(message);
        hook.postDispatch("", message);
    }

    function process(RateLimitedIsm ism, bytes calldata message) external {
        bytes32 id = keccak256(message);
        require(processedAt[id] == 0, "already delivered");
        processedAt[id] = uint48(block.number);
        require(ism.verify("", message), "refused");
    }
}

/// A token transfer from one router to another, in the format the Mailbox sends.
function tokenMessage(uint32 nonce, address from, address to, uint256 amount) pure returns (bytes memory) {
    return abi.encodePacked(
        uint8(3), nonce, uint32(1), uint256(uint160(from)), uint32(2), uint256(uint160(to)), uint256(uint160(from)), amount
    );
}

abstract contract Limits is Test {
    uint256 constant DAY = 86_400;
    uint256 constant OLD = 5 ether;
    uint256 constant NEW = 1000 ether;
    uint256 constant OLD_FULL = (OLD / DAY) * DAY; // whole wei per second
    uint256 constant NEW_FULL = (NEW / DAY) * DAY;

    FakeMailbox mailbox;
    RateLimitedHook hook;
    RateLimitedIsm ism;
    address owner = makeAddr("owner");
    address router = makeAddr("router");
    uint32 nonce;

    event RateLimitSet(uint256 _oldCapacity, uint256 _newCapacity);

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        mailbox = new FakeMailbox();
        hook = new RateLimitedHook(address(mailbox), OLD, DAY, router);
        ism = new RateLimitedIsm(address(mailbox), OLD, DAY, router);
        hook.transferOwnership(owner);
        ism.transferOwnership(owner);
    }

    function transfer(address from, address to, uint256 amount) internal returns (bytes memory) {
        return tokenMessage(nonce++, from, to, amount);
    }

    function send(uint256 amount) internal returns (bytes memory message) {
        message = transfer(router, router, amount);
        mailbox.dispatch(hook, message);
    }

    function raise() internal {
        vm.startPrank(owner);
        ism.setRefillRate(NEW);
        hook.setRefillRate(NEW);
        vm.stopPrank();
    }

}

/// Changing the daily limit of a running route: what Hyperlane's contracts do when the owner calls
/// setRefillRate, which is how the limit of ETH went from 5 to 1000.
contract DailyLimitTest is Limits {
    function test_theTestMessageIsReadAsIntended() public view {
        this.readMessage(tokenMessage(7, router, owner, 123));
    }

    function readMessage(bytes calldata message) external view {
        assertEq(Message.senderAddress(message), router);
        assertEq(Message.recipientAddress(message), owner);
        assertEq(TokenMessage.amount(Message.body(message)), 123);
    }

    // ---------- who may change it ----------

    function testFuzz_onlyOwnerSetsTheLimit(address stranger, uint256 capacity) public {
        vm.assume(stranger != owner);
        vm.startPrank(stranger);
        vm.expectRevert("Ownable: caller is not the owner");
        hook.setRefillRate(capacity);
        vm.expectRevert("Ownable: caller is not the owner");
        ism.setRefillRate(capacity);
        vm.expectRevert("Ownable: caller is not the owner");
        ism.transferOwnership(stranger);
    }

    function test_routerAndMailboxHaveNoPowerOverTheLimit() public {
        for (uint256 i = 0; i < 2; i++) {
            vm.prank(i == 0 ? router : address(mailbox));
            vm.expectRevert("Ownable: caller is not the owner");
            ism.setRefillRate(NEW);
        }
    }

    function test_changeIsAnnouncedAndTouchesNothingElse() public {
        send(1 ether);
        (uint256 level, uint256 updated) = (hook.filledLevel(), hook.lastUpdated());
        skip(1 hours);
        vm.expectEmit(address(hook));
        emit RateLimitSet(OLD / DAY, NEW / DAY);
        vm.prank(owner);
        assertEq(hook.setRefillRate(NEW), NEW / DAY);
        assertEq(hook.filledLevel(), level);
        assertEq(hook.lastUpdated(), updated);
        assertEq(hook.owner(), owner);
        assertEq(hook.sender(), router);
        assertEq(hook.DURATION(), DAY);
    }

    // ---------- what is free after the change ----------

    function test_roundingIsLessThanADayOfWei() public {
        raise();
        assertEq(hook.maxCapacity(), NEW_FULL);
        assertLt(NEW - hook.maxCapacity(), DAY);
    }

    /// No jump right after a transfer: it does not become 1000 at once, it fills over a day.
    function test_afterAFreshTransferItFillsOverADay() public {
        send(4 ether);
        raise();
        assertEq(hook.calculateCurrentLevel(), OLD_FULL - 4 ether);
        skip(1 hours);
        assertApproxEqAbs(hook.calculateCurrentLevel(), 1 ether + NEW / 24, DAY);
        skip(1 days);
        assertEq(hook.calculateCurrentLevel(), NEW_FULL);
    }

    /// The new rate also counts for the time that has already passed since the last transfer.
    function testFuzz_newRateCountsBackToTheLastTransfer(uint256 used, uint256 idle) public {
        used = bound(used, 0, hook.maxCapacity());
        idle = bound(idle, 0, 30 days);
        send(used);
        skip(idle);
        raise();
        uint256 expected = OLD_FULL - used + idle * (NEW / DAY);
        assertEq(hook.calculateCurrentLevel(), expected < NEW_FULL ? expected : NEW_FULL);
    }

    function testFuzz_raisingNeverTakesAwayWhatWasFree(uint256 used, uint256 idle) public {
        used = bound(used, 0, hook.maxCapacity());
        send(used);
        skip(bound(idle, 0, 30 days));
        uint256 before = hook.calculateCurrentLevel();
        raise();
        assertGe(hook.calculateCurrentLevel(), before);
    }

    // ---------- the boundary ----------

    function test_exactlyTheLimitPassesAndOneWeiMoreDoesNot() public {
        raise();
        skip(1 days);
        bytes memory over = transfer(router, router, NEW_FULL + 1);
        vm.expectRevert("RateLimitExceeded");
        mailbox.dispatch(hook, over);
        vm.expectRevert("RateLimitExceeded");
        mailbox.process(ism, over);
        bytes memory message = send(NEW_FULL);
        mailbox.process(ism, message);
        assertEq(hook.calculateCurrentLevel(), 0);
        assertEq(ism.calculateCurrentLevel(), 0);
        bytes memory one = transfer(router, router, 1);
        vm.expectRevert("RateLimitExceeded");
        mailbox.dispatch(hook, one);
    }

    function testFuzz_hugeAmountsAreRefusedNotWrappedAround(uint256 amount) public {
        raise();
        skip(1 days);
        bytes memory message = transfer(router, router, bound(amount, NEW_FULL + 1, type(uint256).max));
        vm.expectRevert("RateLimitExceeded");
        mailbox.dispatch(hook, message);
        vm.expectRevert("RateLimitExceeded");
        mailbox.process(ism, message);
    }

    /// A full limit can be used at once and refills meanwhile, so 24 hours can carry almost twice the limit.
    function test_aDayCanCarryAlmostTwiceTheLimit() public {
        raise();
        skip(1 days);
        send(NEW_FULL);
        skip(DAY - 1);
        send(hook.calculateCurrentLevel());
        bytes memory more = transfer(router, router, 1);
        vm.expectRevert("RateLimitExceeded");
        mailbox.dispatch(hook, more);
    }

    // ---------- transfers that wait ----------

    /// A refusal must not use the message up: it is delivered once there is room.
    function test_waitingTransferArrivesAfterRaising() public {
        mailbox.process(ism, transfer(router, router, 4.8 ether));
        bytes memory waiting = transfer(router, router, 1.45 ether);
        vm.expectRevert("RateLimitExceeded");
        mailbox.process(ism, waiting);
        assertFalse(ism.messageValidated(keccak256(waiting)));
        raise();
        skip(2 minutes); // 0.2 left + 1.39
        mailbox.process(ism, waiting);
        vm.expectRevert("already delivered");
        mailbox.process(ism, waiting);
    }

    /// Why the receiving side is raised first: the other way round, an accepted transfer has to wait.
    function test_raisingOnlyTheSendingSideLetsTransfersGetStuck() public {
        skip(1 days);
        vm.prank(owner);
        hook.setRefillRate(NEW);
        skip(1 days);
        bytes memory message = send(100 ether);
        skip(30 days);
        vm.expectRevert("RateLimitExceeded");
        mailbox.process(ism, message);
        vm.prank(owner);
        ism.setRefillRate(NEW);
        mailbox.process(ism, message);
    }

    // ---------- going back, and wrong values ----------

    function testFuzz_loweringWorksAtOnce(uint256 capacity, uint256 idle) public {
        raise();
        skip(bound(idle, 0, 30 days));
        capacity = bound(capacity, 0, NEW);
        vm.prank(owner);
        hook.setRefillRate(capacity);
        assertLe(hook.calculateCurrentLevel(), capacity);
    }

    /// The contract takes any number. Less than one wei per second blocks the route until it is set again.
    function testFuzz_tooSmallALimitBlocksButCanBeUndone(uint256 capacity) public {
        skip(1 days);
        vm.prank(owner);
        hook.setRefillRate(bound(capacity, 0, DAY - 1));
        assertEq(hook.calculateCurrentLevel(), 0);
        bytes memory message = transfer(router, router, 1);
        vm.expectRevert("RateLimitExceeded");
        mailbox.dispatch(hook, message);
        vm.prank(owner);
        hook.setRefillRate(NEW);
        mailbox.dispatch(hook, message);
    }

    function test_noOverflowInAThousandYears() public {
        raise();
        skip(365_000 days);
        assertEq(hook.calculateCurrentLevel(), NEW_FULL);
    }

    // ---------- nobody else can use the limit up ----------

    function testFuzz_onlyTheRoutersTransfersCount(address stranger, uint256 amount) public {
        vm.assume(stranger != router);
        raise();
        bytes memory notFrom = transfer(stranger, router, amount);
        vm.expectRevert("InvalidSender");
        mailbox.dispatch(hook, notFrom);
        bytes memory notTo = transfer(router, stranger, amount);
        vm.expectRevert("InvalidRecipient");
        mailbox.process(ism, notTo);
        // Real transfers, but asked for by somebody outside the Mailbox
        bytes memory message = transfer(router, router, 1);
        vm.prank(stranger);
        vm.expectRevert("InvalidDispatchedMessage");
        hook.postDispatch("", message);
        vm.prank(stranger);
        vm.expectRevert("InvalidProcessingMessage");
        ism.verify("", message);
    }

    function test_aMessageCountsOnce() public {
        raise();
        bytes memory message = send(1 ether);
        vm.expectRevert("MessageAlreadyValidated");
        hook.postDispatch("", message);
        mailbox.process(ism, message);
        vm.expectRevert("MessageAlreadyValidated");
        ism.verify("", message);
    }
}

/// Random transfers, deliveries, waits and changes of the limit, in any order.
contract LimitUser is Test {
    FakeMailbox public mailbox;
    RateLimitedHook public hook;
    RateLimitedIsm public ism;
    address owner;
    address router;
    uint32 nonce;
    bytes[] waiting;
    uint256 public start = block.timestamp;
    uint256 public sent;
    uint256 public arrived;

    constructor(FakeMailbox m, RateLimitedHook h, RateLimitedIsm i, address o, address r) {
        (mailbox, hook, ism, owner, router) = (m, h, i, o, r);
    }

    function send(uint256 amount) external {
        amount = bound(amount, 0, 1100 ether);
        bytes memory message = tokenMessage(nonce++, router, router, amount);
        bool fits = amount <= hook.calculateCurrentLevel();
        try mailbox.dispatch(hook, message) {
            assertTrue(fits, "sent over the limit");
            sent += amount;
            waiting.push(message);
        } catch {
            assertFalse(fits, "refused although it fits");
        }
    }

    function deliver(uint256 which) external {
        if (waiting.length == 0) return;
        which = bound(which, 0, waiting.length - 1);
        bytes memory message = waiting[which];
        uint256 amount = this.amountOf(message);
        bool fits = amount <= ism.calculateCurrentLevel();
        try mailbox.process(ism, message) {
            assertTrue(fits, "delivered over the limit");
            arrived += amount;
            waiting[which] = waiting[waiting.length - 1];
            waiting.pop();
        } catch {
            assertFalse(fits, "held back although it fits");
        }
    }

    function wait_(uint256 time) external {
        skip(bound(time, 1, 2 days));
        vm.roll(block.number + 1);
    }

    function setLimit(uint256 capacity, bool both) external {
        capacity = bound(capacity, 5 ether, 1000 ether);
        vm.startPrank(owner);
        ism.setRefillRate(capacity);
        if (both) hook.setRefillRate(capacity);
        vm.stopPrank();
    }

    function amountOf(bytes calldata message) external pure returns (uint256) {
        return TokenMessage.amount(Message.body(message));
    }

    /// Everything that was accepted can still arrive, one after the other.
    function deliverAll() external {
        vm.startPrank(owner);
        ism.setRefillRate(1000 ether);
        vm.stopPrank();
        while (waiting.length > 0) {
            skip(1 days);
            vm.roll(block.number + 1);
            mailbox.process(ism, waiting[waiting.length - 1]);
            waiting.pop();
        }
    }
}

contract DailyLimitInvariantTest is Limits {
    LimitUser user;

    function setUp() public override {
        super.setUp();
        user = new LimitUser(mailbox, hook, ism, owner, router);
        targetContract(address(user));
        bytes4[] memory calls = new bytes4[](4);
        (calls[0], calls[1], calls[2], calls[3]) = (LimitUser.send.selector, LimitUser.deliver.selector, LimitUser.wait_.selector, LimitUser.setLimit.selector);
        targetSelector(FuzzSelector({addr: address(user), selectors: calls}));
    }

    /// Whatever the owner sets between 5 and 1000, no more than a full limit and its refill gets through.
    function invariant_neverMoreThanTheLimitAllows() public view {
        uint256 most = 1000 ether + (vm.getBlockTimestamp() - user.start()) * (NEW / DAY);
        assertLe(user.sent(), most);
        assertLe(user.arrived(), user.sent());
        assertLe(hook.calculateCurrentLevel(), hook.maxCapacity());
        assertLe(ism.calculateCurrentLevel(), ism.maxCapacity());
    }

    function afterInvariant() public {
        user.deliverAll();
    }
}
