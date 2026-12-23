# Uydu İzleyici

Uyduların canlı konumunu 3B Dünya üzerinde gösteren, seçtiğiniz yer istasyonu için geçiş saatlerini hesaplayan web uygulaması. Three.js, TypeScript ve SGP4 (`satellite.js`) ile yazıldı.

**[Canlı demo](https://emirhansaral1903.github.io/uydu-izleyici/)**

![Ekran görüntüsü](docs/ekran.jpg)

## Çalıştırma

Node.js 22 veya üstü gerekir.

```
npm install
npm run dev
```

Üretim için `npm run build`, ardından `npm start` (varsayılan adres `http://127.0.0.1:4173`; `HOST` ve `PORT` ortam değişkenleriyle değişir).

### Yayın

Canlı demo GitHub Pages'te, sunucusuz çalışır. `.github/workflows/pages.yml` her push'ta ve 4 saatte bir testleri çalıştırır, CelesTrak verisini `dist/data` içine indirir ve siteyi yeniler. CelesTrak yanıt vermezse önceki yayındaki veri kullanılır. GitHub, 60 gün hareketsiz kalan depolarda zamanlanmış akışları durdurur; o durumda Actions sayfasından yeniden açmak gerekir.

Aynı derlemeyi elle almak için:

```
npm run build:static -- --base=/uydu-izleyici/
node scripts/fetch-data.mjs dist/data
```

## Neler yapar

- Uzay istasyonları, yer gözlem, hava durumu, konumlama, yer sabit, OneWeb ve Starlink grupları (11.000'den fazla uydu)
- Seçili uydunun yörüngesi, yer izi ve görüş alanı konisi
- İstasyondan anlık yükselim, azimut, uzaklık ve Doppler kayması
- 48 saatlik geçiş listesi, gökyüzü grafiği ve çıplak gözle görülebilen aralıklar
- Birden fazla istasyonun geçişlerini karşılaştırma; istasyonu haritadan seçme
- Zaman kaydırıcısı ve 300 kata kadar hızlandırma
- TLE yapıştırarak uydu ekleme

## Doğruluk

**Skyfield ile otomatik test.** `scripts/reference.py` dört uydu (ISS, Sentinel-2A, Göktürk-2, bir Starlink) ve üç istasyon (İstanbul, Sidney, Tromsø) için 48 saatlik referans üretir. Testlerin kabul sınırları:

| Büyüklük | İzin verilen en büyük fark |
|---|---|
| Yükselim ve azimut | 0,05° |
| Uzaklık | 2 km |
| Uzaklık değişim hızı | 5 m/s |
| Geçiş başı, tepesi, sonu | 2 sn |

Tepesi 0,05°'nin altında kalan, ufku sıyıran geçişler karşılaştırmaya girmez.

**Heavens-Above ile elle karşılaştırma.** 23–24 Aralık 2026, İstanbul, ISS, 10° üstü: 12 geçişin 12'si bulundu, başlangıç ve bitişler en çok 1 saniye farklı. Bir görünürlük farkı var: 23 Aralık 04:55 UTC geçişini Heavens-Above görünür sayıyor, bu uygulama saymıyor. O sırada Güneş ufkun 5,5° altında, buradaki eşik ise 6°.

**Sınırlar**

- Yükselim geometriktir; ufka yakın yaklaşık 0,5°'yi bulan atmosferik kırılma eklenmez.
- Yörünge verisi eskidikçe hata büyür. Alçak yörüngede birkaç günden eski veriyle geçiş saatleri kayabilir; uygulama verinin yaşını gösterir.
- "Çıplak gözle görülebilir" yalnızca ışık koşuluna, yükselime (10° üstü) ve uzaklığa (2.500 km altı) bakar. Uydunun parlaklığını ve hava durumunu bilmez.
- Arka plandaki yıldızlar süs amaçlıdır.

## Nasıl çalışır

| Yer | Görev |
|---|---|
| `src/core/orbit.ts` | SGP4 (TEME), ECEF dönüşümü, bakış açıları, Doppler, Güneş |
| `src/core/passes.ts` | Geçiş arama: yükselimin tepelerini bulur, eşik geçişlerini ikiye bölerek çözer |
| `src/core/footprint.ts` | Görüş alanı sınırı, WGS84 elipsoidi üzerinde |
| `src/worker/propagator.ts` | Tüm uyduların SGP4 hesabı, ayrı iş parçacığında |
| `src/scene/` | Three.js sahnesi; ara kareleri GPU ilerletir |
| `server/celestrak.mjs` | CelesTrak verisini 2 saat önbellekte tutar |

Veri TLE değil OMM/JSON olarak alınır, çünkü yeni katalog numaraları klasik TLE'nin 5 hanesine sığmıyor. CelesTrak sık indirmeyi engellediği için önbellek süresini kısaltmayın.

## Testler

```
npm test
```

Referansı yenilemek için, uygulama CelesTrak verisini en az bir kez indirdikten sonra:

```
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install skyfield
.venv\Scripts\python scripts\reference.py
```

## Kaynaklar

Yörünge verisi [CelesTrak](https://celestrak.org). Dünya dokuları [three-globe](https://github.com/vasturiano/three-globe) paketinden (MIT).
