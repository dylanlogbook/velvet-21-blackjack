# Velvet 21 — Private Blackjack Table

Meja blackjack web 4 kursi bergaya klub privat:

| Kursi | Penghuni | Status |
| --- | --- | --- |
| Seat 01 | **Kamu** | Pemain interaktif |
| Seat 02 | **Qoder** | Diisi mesin **Q-EDGE** (algoritma terkunci) |
| Seat 03 | **Prisma** | Pemain otomatis dengan algoritma nilai harapan |
| Seat 04 | **Claude** | Pemain otomatis: nilai harapan + kestabilan hasil |

Tidak ada dependensi npm eksternal. Server, mesin permainan, dan UI semuanya berjalan lokal.

---

## Menjalankan

Prasyarat: **Node.js 20+** (diuji di Node 26, Windows 10).

```powershell
npm start
```

Buka **http://127.0.0.1:3000**.

```powershell
npm test              # tes mesin, pemain, vault, dan integrasi server/SSE
node --test test/engine.test.js test/claude-player.test.js  # tanpa vault Qoder
npm run verify:seat   # verifikasi Seat Qoder terkunci tanpa membuka plaintext
```

Variabel lingkungan opsional:

| Variabel | Default | Fungsi |
| --- | --- | --- |
| `PORT` | `3000` | Port HTTP |
| `HOST` | `127.0.0.1` | Alamat bind |
| `QODER_DELAY_MS` | `900` | Jeda berpikir Seat Qoder (ms) |
| `DEALER_DELAY_MS` | `700` | Jeda tarik kartu dealer (ms) |
| `QODER_SEAT_KEY` | — | Kunci base64 32 byte (alternatif vault DPAPI) |
| `QODER_VAULT_DIR` | `%LOCALAPPDATA%\QoderBlackjackVault` | Lokasi vault kunci lokal |

State meja disimpan di memori proses. Restart server = sesi baru.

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

1. Kamu memasang taruhan, lalu Qoder, Prisma, dan Claude memilih taruhan sebelum kartu dibagikan. Prisma dan Claude memakai taruhan minimum tetap.
2. Kartu dibagikan ke Seat 01, 02, 03, 04, dealer, lalu kartu kedua masing-masing dan kartu tertutup dealer.
3. Giliran pemain berurutan: **Kamu → Qoder → Prisma → Claude → Dealer**.
4. Dealer membuka kartu tertutup dan menarik kartu sampai 17 ke atas (jika masih ada tangan non-blackjack yang belum bust).
5. Pembayaran diselesaikan; saldo, riwayat, dan log diperbarui.

### Pemain Prisma

`src/prisma-player.js` menjalankan Prisma di server. Untuk setiap aksi, Prisma
menghitung distribusi hasil dealer dengan asumsi peluang kartu independen dan
memperhitungkan peek. Prisma membandingkan nilai harapan hit, stand, dan double
yang legal. Pasangan Ace dan 8 di-split jika diizinkan. Taruhannya selalu
minimum meja. Pendekatan ini memakai perkiraan peluang dan tidak menjamin hasil.
Qoder tetap menggunakan algoritmanya sendiri.

### Pemain Claude

`src/claude-player.js` menjalankan Claude di server, dengan taruhan minimum tetap.

1. Untuk setiap aksi legal (hit, stand, double, split) dihitung distribusi hasil
   bersih, sehingga didapat nilai harapan (EV) **dan** variansnya.
2. Aksi yang EV-nya paling jauh 0,02 taruhan di bawah yang terbaik dianggap setara.
3. Di antara aksi setara, dipilih yang variansnya paling kecil.

Dasarnya: selisih EV sekecil itu hampir tak terasa, sedangkan ayunan saldo terasa.
Claude sengaja melepas sedikit EV, jadi pendekatan ini tidak diklaim lebih
menguntungkan daripada Prisma. Keputusannya bisa tampak tidak lazim (misalnya
hit 12 lawan 4, karena peluang seri menurunkan varians).

Informasi yang dipakai: tangan aktif, upcard dealer, aksi legal, dan kartu terbuka
di Seat 01, Seat 03, serta tangan split sendiri. Kartu Qoder, hole card, urutan
shoe, dan `runningCount` tidak dipakai. Perhitungan memakai komposisi shoe 6 deck
dikurangi kartu terlihat (dianggap tetap selama satu keputusan) dan tidak
memodelkan resplit.

### Kontrol

| Aksi | Mouse | Keyboard |
| --- | --- | --- |
| Tambah chip | Klik chip $5 / $25 / $100 / $500 | — |
| Hapus taruhan | tombol **Hapus** | `Backspace` / `Delete` / `C` |
| Bagikan kartu | **Bagikan Kartu** | `Enter` |
| Hit / Stand / Double / Split | tombol aksi | `H` / `S` / `D` / `P` |
| Ronde berikutnya / ulangi taruhan | **Main Lagi** | `Enter` |
| Ubah taruhan | **Ubah Taruhan** | — |

Fitur UI lain: animasi pembagian kartu, visual kartu tertutup, multiple hand setelah split, indikator giliran & status berpikir Qoder, Prisma, dan Claude, feed aktivitas, riwayat ronde, meter kedalaman shoe, efek suara WebAudio (bisa dimatikan), dialog aturan, dan layout responsif desktop/tablet/mobile.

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
2. **Kunci di luar workspace** — kunci acak 32 byte disegel dengan **Windows DPAPI** (`CurrentUser`) dan disimpan di `%LOCALAPPDATA%\QoderBlackjackVault\qoder-seat.key` (atribut hidden, di luar folder proyek, ACL profil pengguna). Kunci tidak pernah ditulis ke repo.
3. **Eksekusi di server** — server mendekripsi ke memori saat start, menjalankan sumber di konteks `vm` terisolasi tanpa `process`, `require`, `fs`, atau objek host, lalu membuang referensi sumber. Browser hanya menerima aksi hasil keputusan, bukan kode atau context internal.
4. **Tidak terekspos lewat HTTP** — hanya folder `public/` yang dilayani. `/seats/qoder/qoder-seat.locked`, `/server.js`, `/src/...` mengembalikan 404/403. Tidak ada endpoint yang mengembalikan isi algoritma. Kartu Qoder juga dimasking di `publicState()` (`{ hidden: true }`) dan log aksinya tidak menyebut rank/suit kartu.
5. **Konteks permainan adil** — Qoder hanya menerima informasi yang terlihat di meja: tangan sendiri, upcard dealer, aksi legal, jumlah kartu terlihat untuk hitungan, dan saldo. Kartu tertutup dealer dan urutan shoe tidak pernah masuk ke konteksnya. Sebaliknya, wajah kartu Qoder tidak dikirim ke pemain.

### Batas keamanan (jujur)

- Perlindungan ini memisahkan **ciphertext di repo** dari **kunci di vault OS**. Agent lain yang hanya menjelajahi workspace proyek tidak bisa membaca algoritma.
- Namun kunci DPAPI bisa dibuka oleh proses apa pun yang berjalan sebagai **akun Windows yang sama** dan memiliki akses penuh ke profil pengguna (misalnya malware atau shell dengan hak penuh). Jika butuh isolasi lebih kuat, jalankan server di akun Windows terpisah.
- Seat terkunci ini **terikat mesin/akun Windows pembuatnya**. Jangan hapus `%LOCALAPPDATA%\QoderBlackjackVault`. Jika vault hilang, berkas `.locked` tidak dapat dibuka dan harus disegel ulang dari sumbernya.
- Jangan menyalin berkas `.locked` ke mesin lain tanpa ikut memindahkan kuncinya.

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

## Struktur Proyek

```
├─ server.js                  HTTP, static, API, SSE
├─ src/
│  ├─ blackjack.js            Mesin permainan (shoe, tangan, giliran, dealer, payout, hitungan)
│  ├─ prisma-player.js        Pemain Seat 03
│  ├─ claude-player.js        Pemain Seat 04
│  └─ seat-vault.js           Enkripsi, DPAPI, sandbox vm, loader Seat Qoder
├─ seats/qoder/
│  └─ qoder-seat.locked       Ciphertext algoritma Qoder (satu-satunya berkas Seat Qoder)
├─ public/
│  ├─ index.html              Kerangka UI
│  ├─ styles.css              Desain Velvet 21 + responsif
│  ├─ app.js                  Render, animasi, kontrol, suara, SSE
│  └─ favicon.svg
├─ tools/
│  ├─ seal-seat.mjs           Segel sumber menjadi .locked
│  └─ verify-seat.mjs         Verifikasi kontrak Seat Qoder
├─ test/
│  ├─ engine.test.js          Aturan & payout (30 tes)
│  ├─ claude-player.test.js   Keputusan & alur ronde Seat 04
│  ├─ seat-lock.test.js       Enkripsi, tamper, kontrak, isolasi berkas
│  └─ server.test.js          HTTP, SSE, header keamanan, ronde penuh
└─ package.json
```

### API singkat

| Metode | Endpoint | Fungsi |
| --- | --- | --- |
| GET | `/api/state` | Snapshot state meja untuk klien |
| GET | `/api/events` | SSE `event: state` setiap state berubah |
| POST | `/api/round/start` | `{ bet }` — mulai ronde (juga bisa dari fase `settled`) |
| POST | `/api/action` | `{ action: "hit" \| "stand" \| "double" \| "split" }` |
| POST | `/api/round/next` | Kembali ke fase taruhan setelah ronde selesai |
| POST | `/api/comp` | Klaim chip komplimen $500 saat saldo < $5 |
| GET | `/api/health` | Health check |

Semua aksi divalidasi ulang di server; klien tidak pernah dipercaya untuk menentukan hasil.
