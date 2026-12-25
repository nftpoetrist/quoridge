# Your first transfer

A 60 second film that shows people on QMS Testnet how to use Quoridge. English text, music, no voice.

| File | What it is |
|---|---|
| `quoridge-first-transfer.mp4` | The film: 1920x1080, 60 frames per second, H.264 and AAC |
| `src/replay.ts` | Answers the site's questions to both chains as they stood at a moment in the past |
| `src/record.ts` | Records the live site while it goes through a real transfer again |
| `src/film.js`, `film.css` | The film: times, camera, movements, words |
| `src/things.js`, `lens.js` | The 3D objects; the camera with motion blur and depth of field |
| `src/music.py` | Composes the music |
| `src/build.ts` | Puts it all together |

## Make it again

Needs Chrome, ffmpeg, Node 22.18+, uv, `web/node_modules` and `npm ci --ignore-scripts` in this folder.

```bash
PORT=4177 node web/serve.ts              # the built site, in another terminal
SITE=http://localhost:4177 node video/launch/src/record.ts   # the recordings, about 40 seconds; needs .local/launch/transfers.json
SAMPLES=24 node video/launch/src/build.ts    # music, picture, file, as the film was made
node video/launch/src/build.ts still 12 40.5   # single pictures, in .cache/stills
```

`SAMPLES` is how many moments are averaged in each picture (12 is enough for a draft). `SCALE=2` with another file name in `OUT` makes a 3840x2160 version; that has not been made or checked yet.

Picture and music share one grid: 120 beats a minute, so a beat is half a second. If a scene moves in `film.js`, move it by whole beats and move the sounds in `music.py` with it.

## What is real in it

- **The site** is the Quoridge site as built on 25 December 2026, recorded from this computer (`SITE=http://localhost:4177`). It is not redrawn. It differs from what https://quoridge.xyz served that day only in the icons of QMS and qQMS and in the bottom strip, which show the official QMS mark. Its card, bar and background were taken as separate layers and set up in a 3D scene.
- **The transfers** are two that were made from the site on 22 December 2026: 1 QMS to 1 qQMS (38 seconds from block to block) and 0.1 SepoliaETH to 0.1 qETH (2 minutes 6 seconds).
- **They are replays, and the film says so.** No new transaction was sent. The recorder gives the site the real answers of both chains for that moment, from nodes that keep old state. When the site asks the wallet to send, the recorder compares the request with the transaction on chain (sender, recipient, data, value: all equal) and returns its hash.
- **The passports** are real checks: the browser verified the real signatures of these transfers while it was recorded.
- **One thing is modelled:** when the QMS block became final is not recorded anywhere. The newest block that is at least 2 blocks and 20 seconds old counts as final, which only moves the moment at which "Waiting for finality" turns to "Confirmed".
- **Time:** the 38 seconds are shown in about 10, with a clock that runs in real seconds and the words "Sped up".
- The wallet address and the balance are blurred. No hash is shown. The date, time and amounts are, so the transfers can be found on the explorers.
- Coins, blocks, signers, spans and tiles are drawings of how the bridge works, not data.

## What each statement rests on

| In the film | Seconds | Checked in |
|---|---|---|
| A test bridge between QMS Testnet and Sepolia | 5 | `README.md`, first paragraph |
| Both faucets are in the Faucet menu | 11 | `web/src/navbar.tsx`; both addresses answered on 25 December 2026 |
| QMS or SepoliaETH, in either direction | 14 | The live site; `web/src/assets.ts` |
| Always 1:1, no pool, no price | 19 | `docs/ARCHITECTURE.md`, "Token model" |
| Both fees are paid in the coin of the sending network and shown before sending | 19 | `README.md`; the live site |
| Locked in the vault contract, minted on the other side | 27, 37 | `docs/ARCHITECTURE.md`, "Token model" |
| The bridge waits until QMS has finalized the block | 29 | `docs/ARCHITECTURE.md`; `attester/src/testnet.ts` |
| QMS finality uses ML-DSA-44 and Ed25519 | 29 | https://docs.qms.finance |
| 2 of 3 ECDSA, 2 of 3 ML-DSA-44, daily limit, emergency stop; all four required | 31-36 | `README.md`; `contracts/src/QuoridgePqIsm.sol` |
| The browser verifies the signatures again, without our servers | 39 | `web/src/passport.ts` |
| Testnets only, not audited, open source | 55 | `README.md`; `SECURITY.md`; `LICENSE` |

Left out on purpose: "quantum safe" and "secure" (the docs explain why), a general transfer time (the film gives the site's own estimate and the time of these two transfers), and any word of a partnership with QMS.

## Rights

- **Music:** computed by `src/music.py`. No samples and no recordings.
- **QMS mark:** the official one from https://qms.finance/icon.svg, on the coins, in the panel and in the strip. Shape and colour (#7a5cff) are unchanged; on the coins it is raised and lit. It belongs to QMS, falls under their terms of use (docs.qms.finance/terms-of-use) and is not covered by the license of this project.
- **3D:** three.js (MIT). **Font:** Instrument Sans, SIL OFL 1.1, the same as on the site. **Logo and icons:** the project's own.
