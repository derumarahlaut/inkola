# Deploy notes (NGINX)

Repo ini memakai file rahasia `/.inkola_secrets/config.secret.php` (berisi DB credentials dan Gemini API key).

Catatan: pada server ini PHP cenderung memakai `open_basedir`, sehingga include file di luar webroot bisa gagal. Karena itu secrets disimpan di dalam webroot **tapi** berada pada path tersembunyi (dot-path) dan **wajib** diblok oleh NGINX.

## 1) Pasang snippet security

1. Copy file snippet ini ke server NGINX Anda (contoh lokasi):
   - `/etc/nginx/snippets/inkola-security-snippet.conf`
2. Isi dengan konten dari file:
   - `nginx.inkola-security-snippet.conf`
3. Include di dalam blok `server { ... }` untuk domain `inkola.polkesban.online`:

```nginx
server {
    server_name inkola.polkesban.online;

    # root web
    root /www/wwwroot/inkola.polkesban.online;

    include /etc/nginx/snippets/inkola-security-snippet.conf;

    # ... konfigurasi PHP-FPM Anda ...
}
```

4. Test & reload:

```bash
nginx -t && systemctl reload nginx
```

## 2) Minimal checks (harus 403/404)

- `https://inkola.polkesban.online/.inkola_secrets/config.secret.php` → harus `403/404`
- `https://inkola.polkesban.online/config.secret.php` → harus `403/404` (file ini tidak dipakai)
- `https://inkola.polkesban.online/api%20-%20copy.php` → harus `403/404`
- `https://inkola.polkesban.online/main%20-%20copy.js` → harus `403/404`

## 3) Endpoint internal untuk rate limit per fitur

Untuk membedakan rate limit **chat** vs **AI** (NGINX tidak praktis membedakan berdasarkan query string `action=`), konfigurasi vhost menambahkan endpoint internal berikut yang semuanya tetap mengeksekusi `api.php` via PHP-FPM:

- `/_api/chat/get` → `action=get_chat`
- `/_api/chat/send` → `action=send_chat`
- `/_api/ai/generate` → `action=ai_generate_content`
- `/_api/ai/predict` → `action=ai_predict_image`

Front-end (main.js) sudah diarahkan untuk memakai endpoint di atas.

## 4) Catatan penting

- Opsi paling aman adalah memindahkan secrets **keluar webroot** dan mengizinkan path tersebut di `open_basedir` (jika dipakai), lalu PHP melakukan `include` via path absolut.
- Gemini API key sebaiknya di-rotate setelah deploy proxy server-side.
