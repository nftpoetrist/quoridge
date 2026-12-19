# QMS Network: bilgi notu

Son kontrol: 19 Aralık 2026. "Ölçüldü" = bizzat sorgulandı. "Doküman" = docs.qms.finance. "Doğrulanmadı" = kullanıcının paylaştığı özetten.

## Bağlantı
| | |
|---|---|
| Chain ID | 19480 (`0x4c18`), ölçüldü |
| RPC | https://rpc.testnet.qms.finance · wss://rpc.testnet.qms.finance |
| Explorer | https://testnet.qmsscan.io (Blockscout) |
| Faucet | https://faucet.testnet.qms.finance (10 QMS/istek, 24 saatte 4 istek: doğrulanmadı) |
| Status | https://status.testnet.qms.finance |
| Docs | https://docs.qms.finance · LLM sürümü: https://docs.qms.finance/llms-full.txt |
| Node | https://github.com/qmsfinance/qms-testnet |

## Teknik gerçekler
- EVM uyumlu (Reth fork), Osaka hard fork. Solidity hedefi `prague` veya `osaka`. (doküman)
- Hedef blok süresi 10 sn (doküman); explorer ortalaması 11,3 sn (ölçüldü).
- `finalized` son bloğun 2-3 blok, 23-35 sn gerisinde (6 örnek, ölçüldü). `safe` = `finalized`. Finality durursa bloklar üretilmeye devam eder, etiket yerinde kalır. (doküman)
- Finality imzası hibrit: ML-DSA-44 + Ed25519. İzinli finalizer seti, QMS Network veya ona bağlı kurumlar işletiyor. (doküman)
- Hesaplar hâlâ klasik Ethereum imzası kullanıyor; PQ hesap yok. (doküman)
- Blob tx yok. `PREVRANDAO` her zaman 0, rastgelelik için kullanılamaz. (doküman)
- Blok gas limiti 36M. Multicall3 ve CREATE2 deployer kurulu. (ölçüldü)
- `0x12`-`0x15` adreslerinde yanıt veren bir precompile görülmedi. (ölçüldü)
- Testnet her an sıfırlanabilir. (doküman)

## Kısıtlar (ölçüldü)
- Halka açık RPC'de `eth_getLogs` en fazla 100 blok.
- `eth_getProof` `finalized` blok için bile reddedildi.
- `debug`/`trace` yok. (doküman)
- QMS node imajları yalnızca x86-64; 200 GB SSD, 4-8 GB RAM. (doküman)

## Madencilik (QUBO) verisi: ölçüldü
Dokümanda yok, explorer'ın kendi kullandığı uçlar. Haber verilmeden değişebilir. CORS başlığı görülmedi, tarayıcı yerine sunucudan çağrılmalı.
- `https://testnet.qmsscan.io/v1/blocks/{n}/qubo`: çözüm, skor, problem hash'i, beacon root
- `https://testnet.qmsscan.io/v1/blocks/{n}/qubo/instance`: problemin tamamı, gzip'li MatrixMarket, ~4,3 MB, 1024x1024

Blok 169254 için yapılan kontroller:
- Skor `x^T Q x` ile yeniden hesaplandı, explorer'daki değerle birebir aynı.
- `beacon_block_root`, 169255'in `parentBeaconBlockRoot` alanıyla aynı.
- Problem hash'inin nasıl hesaplandığı bilinmiyor, doğrulanmadı.
- v1'de problemler rastgele üretiliyor; müşteri problemleri v2 ile gelecek. "Gerçek dünya problemi çözüldü" denmemeli. (doküman)

## Doğrulanmadı (kullanıcının paylaştığı özet)
Mainnet hedefi 2027 ilk yarı · DWF Labs 2,5M$ pre-seed · PQ smart account'lar 2027 1. çeyrek · Builder Program Cohort II son başvuru 31 Aralık 2026 (https://qms.finance/builders-program) · X: https://x.com/QMSNetwork
Resmî köprü yok deniyor; kısa web aramasında da bulunamadı, bu kesin kanıt değil.
