# Lynk.id → Supabase Webhook

## Banyak produk (baru)

Setiap produk punya baris sendiri di tabel `public.products`:

| Kolom | Isi |
|---|---|
| `title` | Judul produk **persis** seperti di Lynk |
| `slug` | Nama pendek untuk link login, contoh `paris-adventure` |
| `access_url` | Link kelas tujuan setelah login (harus `https://`) |
| `active` | `false` = berhenti memberi akses ke pembeli baru |

- Webhook hanya membuat akun untuk produk yang ada (dan aktif) di tabel ini, lalu mencatat haknya di `public.purchases`.
- Link login per produk: `https://hanna872.github.io/lynk-webhook/login/?p=<slug>`. Tanpa `?p`, pembeli melihat semua kelas miliknya.
- Link kelas hanya terlihat oleh akun yang sudah membeli produk itu (RLS).
- `LYNK_PRODUCT_TITLE` sekarang hanya cadangan kalau tabel `products` gagal dibaca.
- Cara termudah menambah produk: aplikasi **Peluncur produk digital** di Claude.

### Kunci penuh website materi (Cloudflare Worker)

Aplikasi Peluncur produk (tab **Kunci website**) membuat kode Worker berisi halaman materi + penjaga pintu:

1. Tanpa cookie → dikirim ke `login/?p=<slug>&gate=1`.
2. Halaman login (kalau sudah login dan memiliki produk) mengantar balik ke `access_url?t=<access_token>`.
3. Worker memeriksa token ke Supabase (`/auth/v1/user` dan `products` lewat RLS), lalu memberi cookie bertanda tangan (HMAC) selama 30 hari dan menghapus `t` dari alamat.
4. Kalau pemeriksaan gagal → `login/?p=<slug>&gate=1&err=1` (tanpa mengantar otomatis lagi, supaya tidak berputar).

Setiap ada pembelian yang sudah dibayar di Lynk.id, webhook ini otomatis membuat akun login di Supabase untuk pembeli.

## URL Webhook

```
https://anjblaomwfalotnqrnhl.supabase.co/functions/v1/lynk-webhook
```

Tempel URL ini di dashboard Lynk.id pada bagian pengaturan Webhook.

## Event trigger

| Event Lynk | Kapan terkirim | Yang dilakukan webhook |
|---|---|---|
| `payment.received` (dengan `message_action = SUCCESS`) | Pembeli sudah selesai membayar | Memverifikasi signature, mengecek judul produk, lalu membuat akun |

Lynk saat ini hanya punya satu event, yaitu `payment.received`.

**Aturannya:** jika ada pembeli yang checkout dan membayar produk **[judul produk di LYNK_PRODUCT_TITLE]**, pembeli itu bisa login di aplikasimu dengan:

- **Email:** email yang dia isi saat checkout di Lynk
- **Password:** 6 digit terakhir nomor HP yang dia isi saat checkout
  (contoh: HP `0812345677889` → password `677889`)

Catatan:
- Kalau email itu **sudah punya akun**, passwordnya **tidak diubah**. Ordernya tetap dicatat.
- Order dengan `refId` yang sama hanya diproses sekali, jadi aman kalau Lynk mengirim ulang (retry).
- Produk lain yang tidak ada di daftar akan dicatat sebagai `ignored_product` tanpa dibuatkan akun.
- Akun langsung aktif karena email dianggap sudah terkonfirmasi, jadi pembeli tidak perlu klik link verifikasi.

## Keamanan (signature)

Lynk mengirim header `X-Lynk-Signature`. Webhook menghitung:

```
sha256( grandTotal + refId + message_id + MERCHANT_KEY )
```

Request hanya diproses kalau hasil hitungannya sama dengan header itu. Kalau tidak sama, request ditolak dengan status 401.

## Secrets (Supabase → Edge Functions → Secrets)

| Nama | Wajib | Isi |
|---|---|---|
| `LYNK_MERCHANT_KEY` | Ya | Merchant key dari Lynk. Key ini baru muncul setelah URL webhook disimpan di Lynk. |
| `LYNK_PRODUCT_TITLE` | Tidak | Judul produk persis seperti di Lynk. Untuk beberapa produk, pisahkan dengan koma. Kalau dikosongkan, semua produk akan memberi akses. |
| `PASSWORD_DIGITS` | Tidak | Jumlah digit akhir nomor HP yang dipakai sebagai password. Default 6. |

> Kalau mau password 4 digit, isi `PASSWORD_DIGITS=4`, **lalu** ubah juga Supabase → Authentication → Providers/Settings → *Minimum password length* jadi 4. Bawaan Supabase minimal 6, jadi tanpa langkah ini pembuatan akun akan gagal.

Selama `LYNK_MERCHANT_KEY` belum diisi, webhook menjawab 200 tapi tidak memproses apa pun. Ini supaya URL bisa disimpan dulu di Lynk.

## Isi folder

```
lynk-webhook/
├── README.md
└── supabase/
    ├── functions/lynk-webhook/index.ts         ← kode webhook (Deno / Supabase Edge Function)
    └── migrations/20261218000000_lynk_orders.sql ← tabel log order + helper cari user
```

## Cek hasil

Semua order tercatat di tabel `public.lynk_orders`. Kolom `status` berisi salah satu nilai berikut:
`user_created` · `user_exists` · `ignored_product` · `error` (alasannya ada di kolom `note`).
Akun pembeli ada di Supabase → Authentication → Users.

## Deploy ulang (kalau pakai Supabase CLI)

```
supabase functions deploy lynk-webhook --no-verify-jwt
```
