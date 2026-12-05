# Maven Roasters Analytics — Web

Fondasi Next.js App Router proyek Maven Roasters Analytics berada di `web/`. BE-01 menyediakan aplikasi, TypeScript, Tailwind CSS, ESLint, dan halaman awal. BE-02 menambahkan koneksi PostgreSQL server-side yang hanya memakai login dashboard read-only.

## Runtime dan dependency

- Stage 08 closure berhasil divalidasi pada Node.js 22.23.5 dan npm 10.9.9. Pada mesin ini runtime standalone berada di `C:\tools\node-v22.23.5-win-x64`; path ini hanya detail environment lokal, bukan requirement aplikasi.
- Validasi Node.js 23.11.0/npm 11.7.0 dari BE-03/BE-04 sebelumnya tetap menjadi riwayat pengujian. Runtime Stage 08 yang diterima adalah Node.js 22.23.5/npm 10.9.9.
- Next.js 16.5.0; React dan React DOM 19.3.1.
- Postgres.js 4.2.0; Zod 4.6.7; `server-only` 0.0.1.
- TypeScript 6.0.3; Tailwind CSS 4.3.5; ESLint 10.16.0.
- `package-lock.json` mengunci dependency; instalasi reproducible memakai `npm ci`.
- `npm ci` dengan Node.js 22.23.5/npm 10.9.9 lulus tanpa `EBADENGINE`; npm audit menemukan 0 vulnerability. Peringatan peer-range untuk ESLint 10 dari plugin ESLint masih ada dan tidak diubah.
- Stage 08 regression: database connection 26/26, BE-03 unit 4/4, analytical integration 27/27, BE-04 unit 7/7, dan production HTTP 157/157 lulus. Typecheck, ESLint, dan Next.js production build juga lulus pada runtime tersebut.

## Environment lokal

Buat `web/.env.local` dari `web/.env.example`, lalu isi hanya `DATABASE_READONLY_URL` dengan URL login `maven_dashboard_login` dan `DATABASE_SSLROOTCERT` dengan path relatif ke root `web/`. Nilai CA yang digunakan saat ini mengarah ke `../database/certs/prod-ca-2021.crt`. File lokal diabaikan Git. Jangan menyalin URL administrator atau ingestion ke aplikasi.

Environment diperiksa secara lazy saat koneksi pertama, bukan saat modul dimuat. Pemeriksaan memvalidasi format PostgreSQL URI, role dashboard, endpoint Session Pooler, database, port, `sslmode=verify-full`, path CA, keterbacaan dan masa berlaku sertifikat. Pesan validasi tidak memuat nilai rahasia.

## Koneksi dan presisi

`src/lib/db/client.ts` menyediakan singleton pool Postgres.js untuk Node.js runtime, maksimum 3 koneksi, connect timeout 15 detik, idle timeout 20 detik, serta cleanup `closeDatabase()` untuk script. `src/lib/env.ts` dan client diberi penanda `server-only`. TLS memakai CA eksplisit, `rejectUnauthorized: true`, dan `servername` yang cocok dengan host; opsi TLS dari URI divalidasi dan tidak dapat melemahkan TLS. Sertifikat harus tersedia di path yang dikonfigurasi pada runtime.

Hasil PostgreSQL `BIGINT` dan `NUMERIC` dipertahankan sebagai string desimal agar nilai ID dan uang tidak kehilangan presisi ketika diserialisasi ke JSON. Tanggal dan waktu dipertahankan sebagai string; `null` tetap `null`. Jangan mengubah monetary value menjadi JavaScript `number` untuk rekonsiliasi.

## Endpoint

- `GET /api/health` memeriksa proses Next.js tanpa koneksi database.
- `GET /api/health/database` menjalankan query read-only ringan dan memberi 200 saat terhubung atau 503 saat tidak tersedia. Respons tidak mengungkap detail koneksi.
- Metode tulis tidak didukung.

## API analitik

BE-03 menyediakan repository dan service server-only; BE-04 mengeksposnya melalui Route Handler GET `/api/v1/*`. Daftar route, parameter filter, format respons/error, pagination, export dan handoff UI dijelaskan pada `docs/backend/api_contract.md`. Pilihan filter dinamis berasal dari PostgreSQL. Semua route memakai `Cache-Control: no-store`; angka ID dan uang dijaga sebagai string exact. Transaction Explorer melakukan search/sort/pagination pada SQL; CSV export mengirim seluruh baris yang sesuai filter dalam batch.

Endpoint health tetap terpisah dari layanan analitik. Process health tidak membuka database; database health hanya menjalankan query ringan yang read-only.

## Perintah dari `web/`

```powershell
npm ci
npm run dev
npm run lint
npm run typecheck
npm run db:validate
npm run analytics:test
npm run analytics:validate
npm run api:test
npm run api:validate
npm run build
npm run start
```

`db:validate` memakai konfigurasi, TLS, dan pool client runtime yang sama; semua query database bersifat SELECT. Hasil rinci disimpan ke `outputs/statistics/backend_database_connection_validation.json` tanpa credential.

`analytics:test` memeriksa filter, kalender, ISO week, presisi aritmetika desimal, dan pencarian literal. `analytics:validate` memanggil analytical services melalui login dashboard read-only untuk rekonsiliasi baseline, filter, ranking, operasi, pagination, dan hash dataset. `api:test` menguji parser query, error tersanitasi, serialisasi exact dan escaping CSV; `api:validate` memeriksa HTTP production server serta snapshot database dan hash dataset sebelum/sesudah. Atur `API_BASE_URL` bila server memakai alamat lain. Semua validator hanya membaca database; API tidak menjalankan mutasi.

## Keterbatasan

Halaman `/` masih placeholder BE-01. API analitik tersedia setelah BE-04; halaman dashboard dan cache/refetch frontend tetap berada pada task UI/frontend berikutnya. Desain dashboard final belum dikerjakan; PRD tidak mensyaratkan login pengguna. Data API Supabase tetap Disabled sesuai konfirmasi pemilik proyek. Koneksi aplikasi menggunakan login database read-only; PostgreSQL tetap menjadi sumber data runtime.
