# Quoridge

Sepolia ile QMS Testnet arasında test köprüsü. Geliştirme aşamasında, yalnızca testnet içindir.

- [Güncel durum ve sıradaki iş](docs/DURUM.md)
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
node attester/test/agents-e2e.ts <klasör>  # isteğe bağlı: resmî Hyperlane ajanlarıyla, aşağıya bakın
scripts/local-chains.sh stop

(cd contracts && forge test)    # kontrat testleri
node attester/test/live-gas.ts  # gerçek testnet'lerde gas simülasyonu, cüzdan gerekmez
```

`local-deploy.sh` her çalıştığında `.local/keys` içindeki yerel test anahtarlarını yeniden üretir.

### Resmî ajanlarla deneme

Hyperlane deposunun `agents-v4.0.0` etiketinde `hyperlane/agents/allow-loopback-local-test.patch` uygulanır, `rust/main` içinde `cargo build --release --locked --bin validator --bin relayer` çalıştırılır ve çıkan klasör teste verilir. Yama yalnızca yerel deneme içindir.

ML-DSA doğrulayıcı denetlenmemiş araştırma kodudur. Gerçek varlıklarla kullanmayın.
