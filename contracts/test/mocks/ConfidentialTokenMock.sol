// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @dev Test-only ERC-7984 token. OpenZeppelin's published npm package excludes its own mocks
///      ("!/mocks/**/*" in its files list), so there is no ready-made mintable confidential token to
///      import. This adds a mint to the shipped {ERC7984} and nothing else, so the deposit tests run
///      against the real transfer, operator and receiver-hook code rather than against a stand-in.
///      It lives under test/ and is never deployed.
contract ConfidentialTokenMock is ERC7984, ZamaBscConfig {
    constructor(string memory name_, string memory symbol_) ERC7984(name_, symbol_, "https://example.invalid/token") {}

    /// @dev Mints a cleartext amount, for test setup only.
    function mint(address to, uint64 amount) external returns (euint64 transferred) {
        euint64 encrypted = FHE.asEuint64(amount);
        FHE.allowThis(encrypted);
        transferred = _mint(to, encrypted);
    }

    /// @dev Mints an amount the caller encrypted, so tests can cover the encrypted-input path too.
    function mintEncrypted(address to, externalEuint64 amount, bytes calldata inputProof)
        external
        returns (euint64 transferred)
    {
        euint64 encrypted = FHE.fromExternal(amount, inputProof);
        FHE.allowThis(encrypted);
        transferred = _mint(to, encrypted);
    }

    /// @dev Matches cUSDCMock on BSC testnet (R3), so test amounts read the same as real ones.
    function decimals() public pure override returns (uint8) {
        return 6;
    }
}
