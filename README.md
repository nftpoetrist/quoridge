# Quoridge

Sepolia ile QMS Testnet arasında test köprüsü. Geliştirme aşamasında, yalnızca testnet içindir.

- [Mimari planı](docs/ARCHITECTURE.md)
- [QMS Network bilgi notu](docs/QMS-NETWORK.md)

## Yerel deneme

Gerekenler: Node 22+, Foundry, Python 3.

```bash
# Hyperlane CLI boşluklu klasör yolunda çalışmadığı için proje dışına kurulur
mkdir -p ~/.qms-bridge-tools && (cd ~/.qms-bridge-tools && npm init -y && npm install --save-exact @hyperlane-xyz/cli@46.0.0)
(cd hyperlane && npm ci) && (cd attester && npm ci)

scripts/local-chains.sh start   # iki yerel zincir
scripts/local-deploy.sh         # Hyperlane, test token'ı, güvenlik modülleri, köprü yolu
node attester/test/e2e.ts       # çift yönlü transfer ve saldırı testleri
scripts/local-chains.sh stop

(cd contracts && forge test)    # kontrat testleri
node attester/test/live-gas.ts  # gerçek testnet'lerde gas simülasyonu, cüzdan gerekmez
```

`local-deploy.sh` her çalıştığında `.local/keys` içindeki yerel test anahtarlarını yeniden üretir.

ML-DSA doğrulayıcı denetlenmemiş araştırma kodudur. Gerçek varlıklarla kullanmayın.
