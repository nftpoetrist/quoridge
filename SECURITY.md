# Security

Quoridge is a testnet project. It has had no external audit and must not hold real assets.

## What protects a transfer

The destination chain requires at least two of three ECDSA signatures, at least two of three ML-DSA-44 signatures, room in the daily limit of the asset and an inactive emergency stop. Each message is accepted once.

## What users have to trust

- **The operator.** One operator runs all twelve signers: three ECDSA and three ML-DSA-44 for each direction. Two keys of each kind can approve any message in their direction, within the daily limit.
- **The owner.** A single ECDSA account can upgrade the contracts and change the checks.
- **The public RPC of QMS Testnet.** It is the only source the signers have for that chain. On Sepolia, two of three providers must agree.
- **The ML-DSA-44 verifier.** It is unaudited research code.
- **The fee keeper.** A service key sets the gas price that delivery fees are based on. A wrong price makes fees too high or too low; it cannot move assets or change a transfer.

Signers wait for QMS finality but do not verify the finalization proof. On Sepolia they wait for 8 blocks, so a deeper reorganization could leave minted tokens without backing.

The full list, with the reasons, is in [Architecture](docs/ARCHITECTURE.md).

## Reporting a problem

Please do not open a public issue. Use "Report a vulnerability" on the Security tab of the repository, and describe what an attacker could do and how to reproduce it. Problems in Hyperlane, the ML-DSA-44 verifier or QMS Network itself should go to those projects.
