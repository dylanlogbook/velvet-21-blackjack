# Velvet 21 — Private Blackjack Table

Meja blackjack web 4 kursi bergaya klub privat:

| Kursi | Penghuni | Status |
| --- | --- | --- |
| Seat 01 | **Kamu** | Pemain interaktif |
| Seat 02 | **Qoder** | Diisi mesin **Q-EDGE** (algoritma terkunci) |
| Seat 03 | AI lain | **Kosong** — menunggu agent lain |
| Seat 04 | AI lain | **Kosong** — menunggu agent lain |

Tidak ada dependensi npm eksternal. Server, mesin permainan, dan UI berjalan lokal; deployment cloud memakai Vercel Functions + Upstash Redis (REST, tanpa SDK).

---

## Menjalankan Lokal

Prasyarat: **Node.js 20+** (diuji di Node 26, Windows 10).

```powershell
npm start
```

Buka **http://127.0.0.1:3000**.

```powershell
npm test              # 40 tes: mesin, vault, API/Redis mock, dan integrasi server
npm run verify:seat   # verifikasi Seat Qoder terkunci tanpa membuka plaintext
```

Di lokal, state disimpan di memori proses (`MemoryStore`) dan klien memakai polling `/api/state`; restart server = sesi baru.

### Variabel lingkungan

| Variabel | Default | Fungsi |
| --- | --- | --- |
| `PORT` | `3000` | Port HTTP lokal (di Vercel diisi otomatis) |
| `HOST` | `127.0.0.1` | Alamat bind lokal |
| `QODER_DELAY_MS` | `900` | Jeda giliran Seat Qoder (ms) |
| `DEALER_DELAY_MS` | `700` | Jeda tarik kartu dealer (ms) |
| `QODER_SEAT_KEY` | — | Kunci base64 32 byte; **wajib di Vercel/cloud**, lokal opsional (fallback DPAPI) |
| `KV_REST_API_URL` | — | URL REST Upstash Redis (diisi integrasi Vercel) |
| `KV_REST_API_TOKEN` | — | Token REST Upstash Redis (diisi integrasi Vercel) |

`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` juga dikenali sebagai fallback. Lihat [.env.example](.env.example).

---

## Aturan Meja

- **6 deck** (312 kartu), diacak ulang sebelum ronde baru saat kartu tersisa di bawah 25% (`cut card` 78 kartu).
- Dealer **berdiri di semua 17**, termasuk soft 17 (**S17**).
- Dealer memeriksa kartu tertutup saat upcard **Ace atau 10** (peek).
- **Blackjack alami 3:2**; kemenangan biasa 1:1; seri mengembalikan taruhan.
- **Double** pada dua kartu pertama, boleh setelah split (**DAS**); setelah double tangan otomatis stand.
- **Split** hingga 4 tangan untuk dua kartu bernilai sama (termasuk pasangan 10-value).
- Split **Ace** hanya mendapat satu kartu per tangan; 21 setelah split bukan blackjack.
- Kartu **Seat Qoder selalu tertutup** sepanjang ronde — termasuk saat showdown. Browser tidak pernah menerima wajah kartu Qoder; yang terlihat hanya aksi, taruhan, dan totalnya (di kursi & log).
- Tangan yang mencapai 21 otomatis stand. Tidak ada insurance/surrender.
- Taruhan kelipatan $5, minimum $5, maksimum $500. Saldo awal tiap pemain $1.000.
- Jika saldo di bawah $5, pemain bisa mengklaim chip komplimen $500 (Qoder otomatis mendapat modal komplimen dari house).

### Urutan & giliran

1. Kamu memasang taruhan, lalu Qoder memilih taruhannya sendiri sebelum kartu dibagikan.
2. Kartu dibagikan ke Seat 01, Seat 02, dealer, lalu kartu kedua masing-masing dan kartu tertutup dealer. Seat 03 & 04 tidak ikut dibagikan karena kosong.
3. Giliran pemain berurutan: **Kamu → Qoder → Dealer**.
4. Dealer membuka kartu tertutup dan menarik kartu sampai 17 ke atas (jika masih ada tangan non-blackjack yang belum bust).
5. Pembayaran diselesaikan; saldo, riwayat, dan log diperbarui.

### Kontrol

| Aksi | Mouse | Keyboard |
| --- | --- | --- |
| Tambah chip | Klik chip $5 / $25 / $100 / $500 | — |
| Hapus taruhan | tombol **Hapus** | `Backspace` / `Delete` / `C` |
| Bagikan kartu | **Bagikan Kartu** | `Enter` |
| Hit / Stand / Double / Split | tombol aksi | `H` / `S` / `D` / `P` |
| Ronde berikutnya / ulangi taruhan | **Main Lagi** | `Enter` |
| Ubah taruhan | **Ubah Taruhan** | — |

Fitur UI: animasi pembagian kartu, kartu Qoder tertutup, multiple hand setelah split, indikator giliran & "Qoder berpikir", feed aktivitas, riwayat ronde, meter kedalaman shoe, efek suara WebAudio (bisa dimatikan), dialog aturan, dan layout responsif desktop/tablet/mobile. Klien melakukan polling adaptif: ~320 ms saat Qoder/dealer berpikir, ~1200 ms saat idle.

---

## Seat Qoder & Kunci Berkas

Algoritma Qoder **tidak ada dalam bentuk plaintext di folder proyek**. Yang tersimpan di repo hanyalah ciphertext:

```
seats/qoder/qoder-seat.locked
```

Isinya:

```json
{ "format": "qoder-seat.locked", "v": 1, "alg": "aes-256-gcm", "iv": "…", "tag": "…", "ct": "…" }
```

Lapisan pengamanannya:

1. **Enkripsi** — AES-256-GCM dengan IV acak dan AAD tetap. Mengubah satu byte ciphertext/tag membuat dekripsi gagal.
2. **Kunci di luar repo** — di lokal Windows, kunci acak 32 byte disegel **Windows DPAPI** (`CurrentUser`) dan disimpan di `%LOCALAPPDATA%\QoderBlackjackVault\qoder-seat.key`. Di Vercel, kunci diberikan lewat Environment Variable `QODER_SEAT_KEY` (disimpan sebagai **Secret** di Vercel; tidak ada di GitHub). Kunci tidak pernah ditulis ke repo.
3. **Eksekusi di server** — fungsi server mendekripsi ke memori, menjalankan sumber di konteks `vm` terisolasi tanpa `process`, `require`, `fs`, atau objek host, lalu membuang referensi sumber. Browser hanya menerima aksi hasil keputusan.
4. **Tidak terekspos lewat HTTP** — hanya folder `public/` yang dilayani sebagai static. `/seats/qoder/qoder-seat.locked`, `/server.js`, `/src/...` tidak dilayani. Kartu Qoder dimasking di `publicState()` (`{ hidden: true }`), metadata `splitAces` disamarkan, dan log aksinya tidak menyebut rank/suit kartu. Snapshot internal di Redis tetap menyimpan kartu asli Qoder hanya untuk kebutuhan server.
5. **Konteks permainan adil** — Qoder hanya menerima informasi yang terlihat di meja: tangan sendiri, upcard dealer, aksi legal, jumlah kartu terlihat untuk hitungan, dan saldo. Kartu tertutup dealer dan urutan shoe tidak pernah masuk ke konteksnya. Sebaliknya, wajah kartu Qoder tidak dikirim ke pemain.

### Batas keamanan (jujur)

- Di lokal, ciphertext di repo terpisah dari kunci DPAPI di vault OS. Agent yang hanya menjelajahi workspace tidak bisa membaca algoritma; tetapi proses yang berjalan sebagai akun Windows yang sama dengan akses penuh ke profil tetap bisa memanggil DPAPI.
- Di Vercel, `QODER_SEAT_KEY` berada di environment Secret Vercel karena function harus mendekripsi algoritma untuk menjalankan Seat Qoder. Siapa pun yang memiliki akses admin ke project Vercel dapat melihat/mengelola Secret tersebut; GitHub hanya berisi ciphertext.
- Seat terkunci lokal terikat mesin/akun Windows pembuatnya. Jangan hapus `%LOCALAPPDATA%\QoderBlackjackVault`. Jika vault hilang, berkas `.locked` harus disegel ulang dari sumbernya.

### Mengganti atau menyegel ulang algoritma

Alat: `tools/seal-seat.mjs` (membaca plaintext dari `--in <file>` atau `stdin`, memvalidasi di sandbox, lalu menulis ciphertext; plaintext tidak pernah disimpan).

```powershell
# Pertama kali: buat kunci lokal baru di vault + tulis seat terkunci
node tools/seal-seat.mjs --init-key --in qoder-source.js

# Ganti algoritma dengan kunci vault yang sama
node tools/seal-seat.mjs --force --in qoder-source.js

# Verifikasi kontrak tanpa membuka plaintext
npm run verify:seat
```

Jika mengganti algoritma dan ingin deploy ke Vercel, perbarui juga Secret `QODER_SEAT_KEY` agar cocok dengan kunci yang dipakai saat menyegel.

Kontrak sumber yang disegel (ekspresi IIFE yang mengembalikan objek):

```js
(function () {
  'use strict';
  return {
    name: 'Qoder',
    engine: 'Q-EDGE',
    decideBet(ctx) { /* kembalikan angka taruhan atau { bet } */ },
    decideAction(ctx) { /* 'hit' | 'stand' | 'double' | 'split' atau { action } */ }
  };
})()
```

`ctx` untuk `decideBet`: `bankroll, minBet, maxBet, betStep, runningCount, unseenCards, decksRemaining, totalCards, round, lastBet, lastNet, rules`.
`ctx` untuk `decideAction`: `bankroll, bet, hand { cards, total, soft, isPair, isBlackjack, cardCount, isSplit, splitAces, doubled }, dealerUp { rank, value }, canHit, canStand, canDouble, canSplit, handIndex, handsCount, maxHands, runningCount, unseenCards, decksRemaining, round, rules`.

---

## Arsitektur Vercel

Proyek Vercel: **https://velvet-21-blackjack.vercel.app** (terhubung ke repo GitHub privat `dylanlogbook/velvet-21-blackjack`, branch `main`).

Karena Vercel Functions bersifat stateless, arsitektur diubah agar tidak bergantung pada proses, timer, atau SSE yang hidup terus:

- **Mesin timer-free** — `Table` tidak lagi memakai `setTimeout`. Saat giliran Qoder/dealer dimulai, engine menyimpan `nextActionAt`. Setiap request/poll memanggil `table.advance(now)` untuk memajukan aksi yang sudah jatuh tempo. State internal diserialisasi lewat `toSnapshot()` / `JSON.stringify` dan dipulihkan di instance function mana pun.
- **Penyimpanan** — lokal: `MemoryStore` (snapshot JSON di memori proses). Vercel: `UpstashStore` (REST ke Upstash Redis, `velvet21:table` + lock `SET NX PX`). Tidak ada SDK tambahan.
- **API Functions** — folder `api/` (`state.js`, `action.js`, `comp.js`, `health.js`, `round/start.js`, `round/next.js`) memakai handler bersama di `src/api-core.js` lewat adaptor `src/vercel.js`.
- **Static** — folder `public/` dilayani langsung oleh Vercel.
- **Klien** — polling adaptif `/api/state`, tanpa EventSource/SSE.
- **Seat Qoder** — `vercel.json` menyertakan `seats/qoder/qoder-seat.locked` di bundle function; kunci diambil dari Secret `QODER_SEAT_KEY`; Redis Upstash terhubung ke project untuk menyimpan state meja.

Deploy ulang:

```powershell
vercel link --yes --project velvet-21-blackjack
vercel --prod
```

atau cukup push ke branch `main` (integrasi Git Vercel akan membangun deployment production).

Deployment production membutuhkan:
- Environment Variable `QODER_SEAT_KEY` (Secret, semua environment).
- Integrasi **Upstash for Redis** (`velvet21-blackjack-kv`) yang mengisi `KV_REST_API_URL` dan `KV_REST_API_TOKEN`.

---

## Struktur Proyek

```
├─ server.js                  Server lokal: static + API handler + MemoryStore
├─ vercel.json                Konfigurasi Vercel Functions (include berkas .locked)
├─ api/                       Vercel Functions: health, state, action, comp, round/start, round/next
├─ src/
│  ├─ blackjack.js            Mesin timer-free + snapshot (shoe, tangan, giliran, dealer, payout)
│  ├─ seat-vault.js           Enkripsi, DPAPI, sandbox vm, loader Seat Qoder
│  ├─ store.js                MemoryStore + UpstashStore (REST Redis + lock)
│  ├─ api-core.js             Handler API bersama (validasi, health, state, action)
│  └─ vercel.js               Adaptor Vercel Functions (Node req/res)
├─ seats/qoder/
│  └─ qoder-seat.locked       Ciphertext algoritma Qoder (satu-satunya berkas Seat Qoder)
├─ public/
│  ├─ index.html              Kerangka UI
│  ├─ styles.css              Desain Velvet 21 + responsif
│  ├─ app.js                  Render, animasi, kontrol, suara, polling
│  └─ favicon.svg
├─ tools/
│  ├─ seal-seat.mjs           Segel sumber menjadi .locked
│  └─ verify-seat.mjs         Verifikasi kontrak Seat Qoder
├─ test/
│  ├─ engine.test.js          Aturan, payout, advance timer-free, snapshot (30 tes)
│  ├─ seat-lock.test.js       Enkripsi, tamper, kontrak, isolasi berkas (6 tes)
│  ├─ api.test.js             UpstashStore + API stateless dengan Redis tiruan (3 tes)
│  └─ server.test.js          HTTP, polling, static, header keamanan, ronde penuh (1 tes)
├─ .env.example               Contoh variabel lingkungan (tanpa nilai rahasia)
└─ package.json
```

### API singkat

| Metode | Endpoint | Fungsi |
| --- | --- | --- |
| GET | `/api/state` | Snapshot state meja; memajukan giliran Qoder/dealer yang sudah jatuh tempo |
| POST | `/api/round/start` | `{ bet }` — mulai ronde (juga bisa dari fase `settled`) |
| POST | `/api/action` | `{ action: "hit" \| "stand" \| "double" \| "split" }` |
| POST | `/api/round/next` | Kembali ke fase taruhan setelah ronde selesai |
| POST | `/api/comp` | Klaim chip komplimen $500 saat saldo < $5 |
| GET | `/api/health` | Health check + jenis storage (`memory` / `redis`) |

Semua aksi divalidasi ulang di server; klien tidak pernah dipercaya untuk menentukan hasil.
