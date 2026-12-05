# Ringkasan EDA — Maven Roasters Analytics

Periode data: 2023-01-01 sampai 2023-06-30 (181 hari kalender).
Record transaksi: 149,116; quantity: 214,470; revenue: USD 698812.33.
Average transaction value: USD 4.69; average daily revenue: USD 3860.84.
Bulan revenue tertinggi: 2023-06 (USD 166485.88); terendah: 2023-02 (USD 76145.19).
Produk quantity tertinggi: Earl Grey Rg (ID 50; 4,708 unit). Kategori revenue tertinggi: Coffee (38.63%).
Produk yang mencapai 80% kumulatif revenue: 43 dari 80 (53.75%). Hasil ABC merupakan segmentasi kontribusi revenue, bukan profit/inventory.
Cabang revenue tertinggi: Hell's Kitchen (ID 8; share 33.84%).
Peak hour: 10:00–10:59; busiest day berdasarkan average transaksi per kalender: Friday (834.65/hari).
Rata-rata transaksi harian Weekend vs Weekday: 815.80 vs 827.00.

## Rekomendasi berbasis bukti
- Gunakan revenue dan quantity sebagai ranking terpisah; kontribusi revenue tidak sama dengan profit.
- Tampilkan pola bulanan, jam, hari, kategori, dan cabang dengan periode/filter yang jelas serta pembanding yang valid.
- Gunakan Pareto/ABC untuk eksplorasi prioritas menu; validasi keputusan dengan konteks biaya dan operasi yang tidak tersedia pada dataset.
- Gunakan puncak permintaan historis sebagai bahan pertimbangan kesiapan operasi, bukan angka pasti kebutuhan pegawai atau stok.

## Keterbatasan
Dataset tidak memiliki customer ID, cost/margin, diskon, inventory, roster tenaga kerja, atau informasi jam buka resmi. Rentang historis hanya enam bulan dan tidak mendukung klaim kausal atau pola musiman tahunan.

## Catatan validasi
Semua rekonsiliasi analitik pada `eda_validation.json` lulus. Baseline PRD Bagian 18 cocok. SHA-256 ketiga file sumber identik sebelum dan sesudah EDA.
