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
- Görüntüleme planı: seçilen yeri Sentinel-1, Sentinel-2, Landsat, Göktürk ve İMECE'nin ne zaman görüntüleyebileceği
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

**Görüntüleme planı, gerçek çekimlerle.** `tests/scenes.json`, 9–22 Aralık 2026 arasında İstanbul, Erzurum, Sidney ve Nairobi üzerinde çekilmiş 54 Sentinel-1, Sentinel-2 ve Landsat sahnesini içerir ([Earth Search](https://earth-search.aws.element84.com/v1) kataloğu).

- Çekilen 54 sahnenin 54'ü planda da var (zaman farkı 20 saniyenin altında).
- Sentinel-2B, Sentinel-2C ve Landsat 9 için planlanan her geçişte gerçekten çekim yapılmış.
- Diğer uydular her geçişte çekmez. Sentinel-1 bir programa göre çalışır, Sentinel-2A bu dönemde eşlerinin yaklaşık üçte biri kadar sahne üretti. Landsat 8'in 11–22 Aralık arasında katalogda hiç sahnesi yoktu; nedeni bulunamadı, bu yüzden planda kapalı başlar.

**Sınırlar**

- Yükselim geometriktir; ufka yakın yaklaşık 0,5°'yi bulan atmosferik kırılma eklenmez.
- Yörünge verisi eskidikçe hata büyür. Alçak yörüngede birkaç günden eski veriyle geçiş saatleri kayabilir; uygulama verinin yaşını gösterir.
- "Çıplak gözle görülebilir" yalnızca ışık koşuluna, yükselime (10° üstü) ve uzaklığa (2.500 km altı) bakar. Uydunun parlaklığını ve hava durumunu bilmez.
- Arka plandaki yıldızlar süs amaçlıdır.

## Görüntüleme planı

![Görüntüleme planı](docs/plan.jpg)

Bir nokta, uydunun uçuş yönüne dik düzleme girdiği anda görülür. Plan bu anı bulur ve bakış açısını algılayıcının sınırıyla karşılaştırır. Alan seçildiğinde aynı hesap 11 × 11 noktada yapılır.

| Uydu | Sınır | Kaynak |
|---|---|---|
| Sentinel-1C, 1D | Sağa bakış, gelme açısı 30,7–45,9° | 40 gerçek IW sahnesinin kenarlarından ölçüldü; [250 km şerit](https://sentiwiki.copernicus.eu/web/s1-mission) ile uyumlu |
| Sentinel-2A, 2B, 2C | ±10,3° (290 km) | [SentiWiki](https://sentiwiki.copernicus.eu/web/s2-mission) |
| Landsat 8, 9 | ±7,5° (185 km) | [HLS kılavuzu](https://lpdaac.usgs.gov/documents/1698/HLS_User_Guide_V2.pdf); sahne kenarlarıyla doğrulandı |
| Göktürk-1 | 15 km şerit, 30° yana yatış | [Şerit](https://www.tufuab.org.tr/uploads/files/articles/gokturk-1-uydu-goruntulerinin-dogruluk-analizi-2206.pdf); yatış, [30°'ye varan çekimlere](https://www.harita.gov.tr/uploads/files/articles/gokturk-1-stereo-uydu-goruntulerinden-dogrudan-yoneltme-ve-yer-kontrol-noktasi-kullanilarak-1805.pdf) dayanan varsayım |
| Göktürk-2 | 20 km şerit, 30° yana yatış | [Uydu görüntü testleri](https://www.researchgate.net/publication/316279819_Gokturk-2_Uydu_Goruntu_Testleri) |
| İMECE | 14 km şerit, 30° yana yatış | [Çerçeve boyutu](https://en.wikipedia.org/wiki/%C4%B0MECE); yatış varsayım |

Optik çekim için Güneş'in hedefte en az 5° yüksekte olması istenir. Bulut, çekim programı ve uydunun çalışır durumda olup olmadığı hesaba katılmaz. Sentinel-1A, 29 Haziran 2026'da görevden çıktığı için listede yok.

## Nasıl çalışır

| Yer | Görev |
|---|---|
| `src/core/orbit.ts` | SGP4 (TEME), ECEF dönüşümü, bakış açıları, Doppler, Güneş |
| `src/core/passes.ts` | Geçiş arama: yükselimin tepelerini bulur, eşik geçişlerini ikiye bölerek çözer |
| `src/core/footprint.ts` | Görüş alanı sınırı, WGS84 elipsoidi üzerinde |
| `src/core/imaging.ts` | Algılayıcı modelleri, çekim fırsatları ve kapsama |
| `src/worker/propagator.ts` | Tüm uyduların SGP4 hesabı, ayrı iş parçacığında |
| `src/scene/` | Three.js sahnesi; ara kareleri GPU ilerletir |
| `server/celestrak.mjs` | CelesTrak verisini 2 saat önbellekte tutar |

Veri TLE değil OMM/JSON olarak alınır, çünkü yeni katalog numaraları klasik TLE'nin 5 hanesine sığmıyor. CelesTrak sık indirmeyi engellediği için önbellek süresini kısaltmayın.

## Testler

```
npm test
```

Gerçek çekim listesini yenilemek için `node scripts/scenes.mjs`. Skyfield referansını yenilemek için, uygulama CelesTrak verisini en az bir kez indirdikten sonra:

```
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install skyfield
.venv\Scripts\python scripts\reference.py
```

## Kaynaklar

Yörünge verisi [CelesTrak](https://celestrak.org). Dünya dokuları [three-globe](https://github.com/vasturiano/three-globe) paketinden (MIT).
