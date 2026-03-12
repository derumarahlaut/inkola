# Google Cloud TTS (opsi backend) — InKoLa

Service TTS tetap memakai endpoint yang sama:
- `https://tts.inkola.polkesban.online/generate_audio`

UI tidak perlu diubah. Pemilihan backend dilakukan lewat environment variable pada server.

## 1) Prasyarat Google Cloud

1. Buat project di Google Cloud.
2. Aktifkan API **Cloud Text-to-Speech**.
3. Buat **Service Account** dan unduh key JSON.
4. Pastikan billing / free trial sesuai akun Anda (Google sering butuh billing account walau ada free tier).

## 2) Simpan kredensial

Simpan file JSON key ke server, misalnya:
- `/www/wwwroot/inkola.polkesban.online/secrets/gcp-tts.json`

Pastikan permission aman (hanya bisa dibaca oleh `www-data`).

## 3) Set environment untuk `text2audio.service`

Tambahkan override systemd:

```bash
sudo systemctl edit text2audio.service
```

Isi:

```ini
[Service]
Environment="TTS_PROVIDER=google"
Environment="GOOGLE_APPLICATION_CREDENTIALS=/www/wwwroot/inkola.polkesban.online/secrets/gcp-tts.json"
# Optional tuning:
Environment="GCP_TTS_LANGUAGE_CODE=id-ID"
Environment="GCP_TTS_VOICE_FEMALE=id-ID-Standard-A"
Environment="GCP_TTS_VOICE_MALE=id-ID-Standard-B"
Environment="GCP_TTS_SPEAKING_RATE=1.0"
Environment="GCP_TTS_PITCH=0.0"
```

Lalu:

```bash
sudo systemctl daemon-reload
sudo systemctl restart text2audio.service
```

## 4) Fallback otomatis

Jika `TTS_PROVIDER=google` tetapi library/kredensial Google tidak valid, service akan tetap mencoba berjalan.
Namun request bisa error sampai kredensial benar. Jika ingin aman 100% selama setup, set:
- `TTS_PROVIDER=edge`

## 5) Catatan biaya

Google Cloud TTS bisa berbiaya jika melewati kuota free tier/trial. Pantau di Google Cloud Console.
