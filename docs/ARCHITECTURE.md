# Quoridge: mimari planı

Durum (20 Aralık 2026): Aşama 2 tamam. Dört kontrol, resmî Hyperlane validator ve relayer'ı ile yerel iki zincirde çalışıyor. Gerçek ağlara deploy yapılmadı.

## Hedef
Sepolia ↔ QMS Testnet arasında, her transferin kanıtını gösteren, hibrit (klasik + post-quantum) imzalı test köprüsü. Yalnızca testnet; gerçek varlık taşımaz.

## Akış
```
Sepolia                        Zincir dışı                         QMS Testnet
test token kilitlenir ──> 3 validator (ECDSA, 2/3)  ──┐
                      ──> 3 PQ imzacı (ML-DSA, 2/3) ──┴─> relayer ──> 4 kontrol ──> qToken basılır
kilit açılır <── 4 kontrol <── relayer <── aynı düzen <───────────── qToken yakılır
```
Validator ve PQ imzacılar yalnızca kaynak zincirde `finalized` olan mesajı imzalar.

## Hedef zincirdeki 4 kontrol (hepsi geçmeli)
| Kontrol | Parça | Kaynak |
|---|---|---|
| 2/3 klasik imza | Multisig ISM | Hyperlane, hazır |
| 2/3 post-quantum imza | Offchain Lookup ISM + ML-DSA-44 doğrulayıcı | Bizim yazacağımız kontrat |
| Günlük limit | Rate Limit ISM | Hyperlane, hazır |
| Acil durdurma | Pausable ISM | Hyperlane, hazır |

Tekrar koruması Hyperlane Mailbox'tadır.
PQ imzası şunlara bağlanır: protokol etiketi, kurulum kimliği, kaynak zincir, kaynak Mailbox, hedef zincir, mesaj kimliği. Kurulum kimliği her kurulumda rastgeledir: testnet sıfırlanırsa eski imzalar geçmez.
PQ anahtarları 32 byte tohumdan türetilir ve zincirdeki kopya birebir karşılaştırılır. Bu kontrol zorunludur (`contracts/lib/evm-ml-dsa-verifier/docs/SAFETY.md`, bölüm 3).

## Token modeli
Kilitle-bas: likidite havuzu yok. İlk token kendi `tUSD` test token'ımız, QMS'te `qtUSD`. Sonra test QMS'i Sepolia'da `wQMS` olarak.

## Bileşenler
1. `contracts/`: `TestUSD`, `QuoridgePqIsm` ve testleri; sabitlenmiş ML-DSA doğrulayıcı
2. `hyperlane/`: ağ tanımları, core ve köprü yolu ayarları
3. `attester/`: PQ imzacı (`signer.ts`), imza toplayıcı (`gateway.ts`), kurulum ve uçtan uca test
4. `scripts/`: yerel zincirler ve kurulum
5. Yapılacak: ajanların sunucu kurulumu, `api/` (zincir ve QUBO verisi), `web/` (Next.js, wagmi, viem)

İmzacılar istek üzerine imza atmaz, yalnızca zinciri izler. Toplayıcıda anahtar yoktur, imza uyduramaz.

## Transfer Pasaportu
Kaynak/hedef tx, finality süresi, klasik ve PQ imzalar (tarayıcıda yeniden doğrulanır), kaynak/hedef QMS bloğunun QUBO çözümü ve yeniden hesaplanan skoru. QUBO bilgilendirme amaçlıdır, köprü güvenliğine katkısı yoktur.

## Doğrulanan dayanaklar
- Hyperlane registry'sinde QMS yok: QMS tarafına Hyperlane'i biz kuracağız. Sepolia'da kurulu.
- Hyperlane ajan kodu `finalized` etiketini destekliyor.
- Offchain Lookup ISM relayer tarafından destekleniyor: relayer'ı değiştirmek gerekmemeli.
- ML-DSA-44 doğrulama: Fireblocks'un beyanı 1.226.311 gas; anahtar kaydı ~4,11M gas, bir kez. MIT lisanslı, **denetlenmemiş araştırma kodu**. https://github.com/fireblocks-labs/evm-ml-dsa-verifier
- Lisanslar: Hyperlane Apache 2.0.

## Ölçülen gas
| Ne | Gas |
|---|---|
| 1 ML-DSA doğrulaması, canlı QMS Testnet'te simülasyon | 1.339.552 |
| 1 ML-DSA doğrulaması, canlı Sepolia'da simülasyon | 1.335.318 |
| Tüm kontrollerle bir teslimat (2 PQ + 2 klasik imza), yerel | ~2,85M |
| PQ modülünün kurulumu, zincir başına, yerel | ~24,6M (birkaç işlem) |

QMS blok limiti 36M, işlem başına Osaka sınırı 16,7M. Simülasyon: `node attester/test/live-gas.ts`

## Henüz kanıtlanmayanlar
- Resmî ajanlar (`agents-v4.0.0`) yalnızca yerelde denendi. Relayer'da tek değişiklik vardı: yerel adresteki gateway'e izin (`hyperlane/agents/allow-loopback-local-test.patch`). Servisler Mac'te çalıştığı sürece testnet'te de bu yamalı sürüm kullanılacak; sunucuya taşınınca değişiklik yapılmamış resmî sürüme geçilecek.
- İmzacı tek bir RPC'ye güvenir. Yalan söyleyen bir RPC imzacıyı yanıltabilir; imzacılar farklı RPC kullanmalı.
- Köprü yolunun sahibi bu kontrolleri değiştirebilir. Sahip anahtarı multisig olmalı.

## Gerçek kurulum için öğrenilenler
- **Sepolia'ya kendi core kurulumumuz yapılacak.** Ortak Sepolia kurulumunun ağacında 874.596 mesaj var; validator hepsini taramak zorunda kalırdı.
- **Değiştirilmemiş resmî relayer, gateway için herkese açık adres ister.** Yerel ve özel IP'leri reddediyor, yönlendirmeleri izlemiyor. Mac'te yama ile aşılıyor.
- Relayer, `OffchainLookup` hatasını RPC'nin hata metninden okuyor. QMS ve denenen iki Sepolia RPC'si uygun cevap veriyor (simülasyonla ölçüldü); Anvil vermiyor, yerel testte araya çevirici konuyor. Yeni bir RPC eklerken bunu kontrol et.
- Ajanların çalıştığı klasörde bir `config` dizini bulunmalı, boş olabilir.
- 19480 Hyperlane'de başka bir ağa ayrılmamış. 31337 ayrılmış olduğu için yerel zincirler 91001 ve 91002.

## Açık sorular ve karar kapıları
| Soru | Nasıl ölçülür | Olumsuzsa |
|---|---|---|
| Hyperlane QMS'te çalışıyor mu? (resmî ajanlarla yerelde çalıştı) | Aşama 3 | Aynı 2/3 mantığıyla küçük özel kontrat |
| Relayer 100 blokluk log limitiyle çalışıyor mu? | Aşama 3 | dRPC anahtarı veya kendi node'umuz |
| QMS finality kanıtı dışarı açılıyor mu? | Node API'si veya ekibe soru | Pasaport yalnızca `finalized` durumunu gösterir |

## Aşamalar
0. ✅ Araçlar: Foundry (zaten kuruluymuş), Hyperlane CLI, git deposu. Docker yalnızca validator/relayer ajanları için gerekecek
1. ✅ İki yerel zincirde çift yönlü transfer (`scripts/local-e2e.sh`)
2. ✅ Dört kontrol, PQ ISM, saldırı testleri, gas ölçümü
3. Sepolia ↔ QMS Testnet'te gerçek çift yönlü transfer
4. Site, Pasaport, güvenlik paneli
5. Hata senaryoları, izleme, sunucuya taşıma
6. Demo, açık kaynak, Builder Program başvurusu

## Kabul ölçütleri
- İki yönde transfer tamamlanır; aynı mesaj ikinci kez işlenemez.
- Tek klasik veya tek PQ imzayla, ya da iki türden yalnızca biriyle transfer geçmez.
- Her gruptan bir imzacı kapalıyken köprü çalışır.
- Finality durursa transfer bekler, sonra tamamlanır.
- Basılan miktar kilitli miktarı aşmaz.

## Güven sınırları (sitede açıkça yazılacak)
- Bütün imzacıları tek kişi işletirse köprü o kişiye güvenir.
- Kontrat yöneticisi kuralları değiştirebilir; anahtarı sunucuda tutulmaz.
- Cüzdan imzaları, yönetici anahtarı ve Sepolia klasiktir: "tamamen kuantum güvenli" denmez.
- ML-DSA doğrulayıcı denetlenmemiştir.
