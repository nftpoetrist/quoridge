# Security

Quoridge is a testnet project. It has had no external audit and must not hold real assets.

## What protects a transfer

The destination chain requires at least two of three ECDSA signatures, at least two of three ML-DSA-44 signatures, room in the daily limit of the asset and an inactive emergency stop. Each message is accepted once.

## What users have to trust

- **The operator.** One operator runs all twelve signers: three ECDSA and three ML-DSA-44 for each direction. Two keys of each kind can approve any message in their direction, up to the daily limit. For SepoliaETH, 1,000 a day, that is far more than the vault has held so far, so the limit would not save it; only the emergency stop would, and the owner has to use it by hand.
- **The owner.** A single ECDSA account can upgrade the contracts and change the checks.
- **The public RPC of QMS Testnet.** It is the only source the signers have for that chain. False data from it could make them release what is locked on Sepolia. On Sepolia, two of three providers must agree.
- **The ML-DSA-44 verifier.** It is unaudited research code.
- **The fee keeper.** A service key sets the gas price that delivery fees are based on. A wrong price makes fees too high or too low; it cannot move assets or change a transfer.

The daily limit is shared by everyone. A few large transfers can use it up, and what does not fit any more waits until enough has refilled.

Signers wait for QMS finality but do not verify the finalization proof. On Sepolia they wait for 8 blocks, so a deeper reorganization could leave minted tokens without backing.

The full list, with the reasons, is in [Architecture](docs/ARCHITECTURE.md).

## Swaps

A swap is not a transfer of the bridge. The wallet calls the router of Qwap, an exchange on QMS Testnet, and nothing above protects it. Quoridge has no contract that receives approvals.

- The page approves exactly the amount of the swap, only to that router, and sends the result only to the sender's own address.
- Before every swap it compares the code of the router with the version it was written for. After a testnet reset, something else could stand at the same address.
- Every swap has a minimum and a deadline, both enforced by Qwap's contract.
- The page trusts the public RPC of QMS Testnet for the price. A false price would also make the minimum false. A false network fee is limited: the page proposes at most 100 gwei per unit of gas and refuses above that.
- Qwap's tokens are test tokens that one account can create without limit.

## Reporting a problem

Please do not open a public issue. Use "Report a vulnerability" on the Security tab of the repository, and describe what an attacker could do and how to reproduce it. Problems in Hyperlane, the ML-DSA-44 verifier or QMS Network itself should go to those projects.
