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
- Bu gece ne görünür: seçilen yerden o gece çıplak gözle görülebilecek uydular, tahmini parlaklıkları ve takvime ekleme (.ics)
- Görüntüleme planı: seçilen yeri Sentinel-1, Sentinel-2, Landsat, Göktürk ve İMECE'nin ne zaman görüntüleyebileceği
- GNSS görünürlüğü: GPS, Galileo, GLONASS ve BeiDou uydularından hangilerinin göründüğü, konum hassasiyetinin (DOP) gün içindeki değişimi, bina ya da dağ engelinin etkisi
- Paylaşılabilir bağlantı: açık sekme, uydu, yer, saat ve kamera açısı adreste taşınır
- Yakın geçişler: seçili uydunun önümüzdeki günlerde hangi uydulara ne kadar yaklaşacağı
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

Tepesi 0,05°'nin altında kalan, ufku sıyıran geçişler karşılaştırmaya girmez. Bu karşılaştırma kırılmasız (geometrik) yükselimle yapılır; uygulamanın gösterdiği yükselime eklenen kırılma ayrıca Skyfield'in değerleriyle sınanır (fark 0,002°'nin altında).

**Heavens-Above ile elle karşılaştırma.** 23–24 Aralık 2026, İstanbul, ISS, 10° üstü: 12 geçişin 12'si bulundu, başlangıç ve bitişler en çok 1 saniye farklı. Bir görünürlük farkı var: 23 Aralık 04:55 UTC geçişini Heavens-Above görünür sayıyor, bu uygulama saymıyor. O sırada Güneş ufkun 5,5° altında, buradaki eşik ise 6°.

**Gece listesi, Heavens-Above ile.** 23 Aralık 2026'da beş şehir (İstanbul, Sidney, Nairobi, Santiago, Oslo) için yapılan karşılaştırma:

- Yörünge verisi ve parlaklığı bilinen uyduların 485 geçişinden 474'ü bulundu. Kaçan 11'i alacakaranlıkta; Heavens-Above onları da listeler, burada sınır Güneş'in 6° altta olmasıdır.
- En yüksek nokta saatinde ortanca fark yaklaşık 1 saniye, parlaklıkta 0,05 kadir. Birkaç geçişte parlaklık farkı 1 kadiri aşıyor.
- Bu, gerçek parlaklığın doğrulaması değildir: iki hesap da aynı standart parlaklık listesine dayanır.
- Heavens-Above'ın listelediği 379 uydunun 87'si (bazı askeri uydular, eski yük uyduları ve roket parçaları) burada yok, çünkü CelesTrak yörüngelerini vermiyor ya da taranan gruplarda değiller.

İstanbul, Sidney ve Nairobi'nin 150 geçişi `tests/bright-passes.json` içinde otomatik testte kullanılır.

**Görüntüleme planı, gerçek çekimlerle.** `tests/scenes.json`, 9–22 Aralık 2026 arasında İstanbul, Erzurum, Sidney ve Nairobi üzerinde çekilmiş 54 Sentinel-1, Sentinel-2 ve Landsat sahnesini içerir ([Earth Search](https://earth-search.aws.element84.com/v1) kataloğu).

- Çekilen 54 sahnenin 54'ü planda da var (zaman farkı 20 saniyenin altında).
- Sentinel-2B, Sentinel-2C ve Landsat 9 için planlanan her geçişte gerçekten çekim yapılmış.
- Diğer uydular her geçişte çekmez. Sentinel-1 bir programa göre çalışır, Sentinel-2A bu dönemde eşlerinin yaklaşık üçte biri kadar sahne üretti. Landsat 8'in 11–22 Aralık arasında katalogda hiç sahnesi yoktu; nedeni bulunamadı, bu yüzden planda kapalı başlar.

**GNSS, gerçek alıcı kaydıyla.** `tests/gnss-obs.json`, İTÜ'deki IGS istasyonu ISTA'nın 21 Aralık 2026 kaydından 5 dakikada bir alınmış 287 anı içerir.

- Alıcının izlediği 8.384 uydu gözleminin tamamı hesapta da ufkun üstünde. Tek istisna, yörünge verisi yaklaşık olan iki GLONASS uydusunun 3 gözlemi; onlarda fark 3°'nin altında.
- 15° üstünde beklenen 3.752 GPS ve GLONASS gözleminin 3.733'ünü (%99,5) alıcı da izlemiş. Bu iki sistemle hesaplanan PDOP, alıcının izlediği uydularla bulunandan en çok 0,09 farklı; alıcının kesintiye uğradığı bir an karşılaştırma dışı.
- Galileo ve BeiDou için ters yönde karşılaştırma yapılamadı: bu alıcı Galileo'yu yaklaşık 30° altında, BeiDou'nun C30 ve sonrasını hiç izlemiyor.

**Yakın geçişler, SOCRATES ile.** 23 Aralık 2026 tarihli [CelesTrak SOCRATES](https://celestrak.org/SOCRATES/) listesinden, iki uydunun da aynı yörünge verisiyle hesaplandığı 3.244 yaklaşma denendi.

- 3.244'ünün tamamı bulundu. Uzaklık farkı ortanca 0,3 m, en çok 11 m; zaman farkı en çok 0,01 saniye.
- Ters yönde: yörünge verisi aynı olan 169 uydunun (Starlink dışı) başka takımlara 3 günde yaptığı 106 yaklaşmanın 106'sı SOCRATES'te de var.
- SOCRATES aynı takımın çalışan uydularını (Starlink–Starlink gibi) birbiriyle taramaz; burada onlar da listelenir.
- Bu, hesabın doğrulamasıdır; verinin değil. Yörünge verisi tazelendiğinde UUİ ile COSMOS 1174'ün yaklaşması 1,5 km'den 10,7 km'ye çıktı.

116 yaklaşma `tests/approaches.json` içinde otomatik testte kullanılır.

**Sınırlar**

- Gece listesindeki parlaklık bir tahmindir. Uydu yaygın yansıtan bir küre sayılır; duruşu, parlamalar ve ufka yakın hava sönümü hesaba katılmaz.
- "Uydu" sekmesindeki yükselim ve geçiş saatleri, ufukta yaklaşık 0,5°'yi bulan atmosferik kırılmayı 10 °C ve 1010 mbar için içerir. Gece listesi ve GNSS yükselimi geometriktir; gece sınırı olan 10°'de fark 0,1°'dir.
- Yörünge verisi eskidikçe hata büyür. Alçak yörüngede birkaç günden eski veriyle geçiş saatleri kayabilir; uygulama verinin yaşını gösterir.
- "Çıplak gözle görülebilir" yalnızca ışık koşuluna, yükselime (10° üstü) ve uzaklığa (2.500 km altı) bakar. Uydunun parlaklığını ve hava durumunu bilmez.
- Arka plandaki yıldızlar süs amaçlıdır.

## Bu gece ne görünür?

![Bu gece ne görünür](docs/gece.jpg)

Bir uydu 10° üstünde, Güneş ışığında ve gökyüzü karanlıkken (Güneş 6° altta) görünür sayılır. Parlaklık şöyle bulunur:

    kadir = standart + 5·log10(uzaklık / 1000 km) − 2,5·log10(aydınlık kesir)

Standart parlaklıklar [Mike McCants'ın listesinden](https://www.mmccants.org/tles/intrmagdef.html) gelir (1000 km uzakta ve tam aydınlıkken). Listede olmayan 10 parlak uydunun değeri [Heavens-Above](https://www.heavens-above.com) sayfalarından alındı. Yörüngeler CelesTrak'ın "visual" grubu, roket gövdeleri ve COSMOS uydularıdır; en elverişli durumda bile 5 kadirden sönük kalanlar elenir. Parlaklığı bilinmeyen uydular (yeni BlueBird'ler gibi) ve Starlink'ler listede yoktur.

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

## GNSS görünürlüğü

![GNSS görünürlüğü](docs/gnss.jpg)

DOP, uyduların gökyüzündeki dizilişinin ölçüm hatasını kaç kat büyüttüğünü gösterir; küçük olan iyidir. Hesapta üç konum bilinmeyeni ve her sistem için ayrı bir alıcı saati vardır. PDOP 2'ye kadar "çok iyi", 5'e kadar "iyi", 10'a kadar "orta" sayılır.

- **Engel.** Cadde ve tek yöndeki bina, uzun ve düz bir duvar gibi modellenir: tepesi tam karşıda en yüksek, yanlara doğru alçalır. Avlu her yönde aynı yüksekliktedir. Gerçek bina planı ve arazi kullanılmaz.
- **Sağlık ve kod.** CelesTrak uyduların yayın kodunu ve çalışıp çalışmadığını tam vermez. Bunlar IGS'nin günlük yayın efemerisinden alınır: uydunun yayınladığı konum, yörünge verisindeki en yakın uyduyla eşleştirilir (ortanca fark 1–2 km). Dosya alınamazsa bütün uydular çalışıyor sayılır ve panel bunu yazar.
- **Hesaba katılmayanlar.** Sinyal yansıması, atmosfer, alıcının hangi sistemleri desteklediği ve noktanın rakımı.

## Yakın geçişler

![Yakın geçişler](docs/yaklasma.jpg)

Seçili uydu, uygulamanın bildiği bütün uydularla (yaklaşık 13.800) karşılaştırılır. İki uydunun arası ne hızlarının toplamından çabuk kapanabilir ne de yerçekiminin izin verdiğinden çabuk yön değiştirebilir; uzaktayken bu süre atlanır, yakındayken en yakın an ikiye bölmeyle bulunur.

- **Çarpışma uyarısı değildir.** Açık yörünge verisinin hatası günde birkaç kilometreyi bulabilir, uydular manevra yapar. Çarpışma olasılığı hesaplanmaz.
- **Enkaz parçaları taranmaz.** Listede yalnızca açılabilen gruplar ile parlak roket gövdeleri ve COSMOS uyduları vardır.
- **Yan yana uçanlar** (kenetli modüller, saniyede 100 metreden yavaş yaklaşanlar) tabloya girmez.

## Paylaşılan bağlantı

"Paylaş" düğmesi, ekranı `#ekran=gece&uydu=48274&yer=41.0082,28.9784&saat=…` biçiminde bir adrese yazar. `#` sonrası sunucuya gönderilmez, ama bağlantıyı alan herkes seçtiğiniz konumu görür. İstasyon adları ve elle eklenen TLE'ler bağlantıya konmaz. Açan kişinin kendi istasyonları ve ayarları, o ayarı kendisi değiştirmedikçe korunur.

## Nasıl çalışır

| Yer | Görev |
|---|---|
| `src/core/orbit.ts` | SGP4 (TEME), ECEF dönüşümü, bakış açıları, Doppler, Güneş |
| `src/core/passes.ts` | Geçiş arama: yükselimin tepelerini bulur, eşik geçişlerini ikiye bölerek çözer |
| `src/core/footprint.ts` | Görüş alanı sınırı, WGS84 elipsoidi üzerinde |
| `src/core/imaging.ts` | Algılayıcı modelleri, çekim fırsatları ve kapsama |
| `src/core/gnss.ts` | Engel modeli, DOP, günlük gökyüzü tablosu |
| `src/core/night.ts` | Gece sınırları, parlaklık ve görünen geçişler |
| `src/core/close.ts` | Yakın geçiş arama |
| `src/core/refraction.ts` | Atmosferik kırılma |
| `src/core/pack.ts`, `server/pack.mjs` | Statik yayındaki sıkıştırılmış veri biçimi |
| `src/core/link.ts` | Paylaşılan bağlantının yazılması ve okunması |
| `src/core/ics.ts` | Takvim dosyası |
| `src/worker/propagator.ts` | Tüm uyduların SGP4 hesabı, ayrı iş parçacığında |
| `src/scene/` | Three.js sahnesi; ara kareleri GPU ilerletir |
| `server/celestrak.mjs` | CelesTrak verisini 2 saat önbellekte tutar |
| `server/gnss.mjs` | GNSS yayın efemerisini okur, uydu kodunu ve sağlığını bulur |

Veri TLE değil OMM/JSON olarak alınır, çünkü yeni katalog numaraları klasik TLE'nin 5 hanesine sığmıyor. CelesTrak sık indirmeyi engellediği için önbellek süresini kısaltmayın.

## Testler

```
npm test
```

Gerçek çekim listesini yenilemek için `node scripts/scenes.mjs`, yakın geçiş örneği için `node scripts/socrates.mjs`, parlaklık listesi için `node scripts/magnitudes.mjs`, GNSS alıcı kaydı için `node scripts/gnss-obs.mjs 2026-12-21`. Skyfield referansını yenilemek için, uygulama CelesTrak verisini en az bir kez indirdikten sonra:

```
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install skyfield
.venv\Scripts\python scripts\reference.py
```

## Kaynaklar

Yörünge verisi [CelesTrak](https://celestrak.org). Standart parlaklıklar [Mike McCants](https://www.mmccants.org). GNSS yayın efemerisi ve ISTA alıcı kaydı [IGS](https://igs.org), [BKG](https://igs.bkg.bund.de) sunucusundan. Yakın geçiş karşılaştırması [CelesTrak SOCRATES](https://celestrak.org/SOCRATES/). Dünya dokuları [three-globe](https://github.com/vasturiano/three-globe) paketinden (MIT), WebP'ye çevrildi.

## Lisans

Kod [MIT](LICENSE) lisanslıdır. Yörünge verisi ve diğer kaynaklar kendi koşullarına tabidir.
