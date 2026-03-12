from flask import Flask, request, jsonify, send_file
from flask_cors import CORS

import asyncio
import edge_tts
import re
import os
import hashlib
from tempfile import NamedTemporaryFile
from functools import lru_cache
import traceback
import time
import threading

try:
    from google.cloud import texttospeech  # type: ignore
except Exception:
    texttospeech = None

app = Flask(__name__)
CORS(app)


# Simple cache: hash text+voice, cache file path
TTS_CACHE_DIR = "tts_cache"
os.makedirs(TTS_CACHE_DIR, exist_ok=True)

# Cache controls (avoid unbounded disk growth)
TTS_CACHE_MAX_BYTES = int(os.getenv("TTS_CACHE_MAX_BYTES", str(512 * 1024 * 1024)))  # 512MB
TTS_CACHE_MAX_AGE_SECONDS = int(os.getenv("TTS_CACHE_MAX_AGE_SECONDS", str(14 * 24 * 3600)))  # 14 days
TTS_CACHE_CLEAN_INTERVAL_SECONDS = int(os.getenv("TTS_CACHE_CLEAN_INTERVAL_SECONDS", "60"))

# Provider selection: 'edge' (default) or 'google'
TTS_PROVIDER = (os.getenv("TTS_PROVIDER", "edge") or "edge").strip().lower()

# Google Cloud TTS settings (optional)
GCP_TTS_LANGUAGE_CODE = os.getenv("GCP_TTS_LANGUAGE_CODE", "id-ID")
GCP_TTS_VOICE_FEMALE = os.getenv("GCP_TTS_VOICE_FEMALE", "id-ID-Standard-A")
GCP_TTS_VOICE_MALE = os.getenv("GCP_TTS_VOICE_MALE", "id-ID-Standard-B")
GCP_TTS_SPEAKING_RATE = float(os.getenv("GCP_TTS_SPEAKING_RATE", "1.0"))
GCP_TTS_PITCH = float(os.getenv("GCP_TTS_PITCH", "0.0"))

# Basic abuse guardrails
TTS_MAX_TEXT_CHARS = int(os.getenv("TTS_MAX_TEXT_CHARS", "5000"))
TTS_ALLOWED_VOICES = set(
    v.strip() for v in os.getenv("TTS_ALLOWED_VOICES", "id-ID-GadisNeural,id-ID-ArdiNeural").split(",") if v.strip()
)

_last_cache_cleanup = 0.0
_cache_cleanup_lock = threading.Lock()

def get_cache_path(text, voice):
    h = hashlib.sha256((voice + '|' + text).encode('utf-8')).hexdigest()
    return os.path.join(TTS_CACHE_DIR, f"{h}.mp3")


def maybe_cleanup_cache():
    """Best-effort cache cleanup to prevent disk filling up.

    - Delete files older than TTS_CACHE_MAX_AGE_SECONDS
    - Enforce total cache size <= TTS_CACHE_MAX_BYTES by deleting oldest files
    - Runs at most once per TTS_CACHE_CLEAN_INTERVAL_SECONDS
    """
    global _last_cache_cleanup
    now = time.time()
    if (now - _last_cache_cleanup) < TTS_CACHE_CLEAN_INTERVAL_SECONDS:
        return

    with _cache_cleanup_lock:
        now = time.time()
        if (now - _last_cache_cleanup) < TTS_CACHE_CLEAN_INTERVAL_SECONDS:
            return
        _last_cache_cleanup = now

        try:
            entries = []
            total = 0
            cutoff = now - max(0, TTS_CACHE_MAX_AGE_SECONDS)

            for de in os.scandir(TTS_CACHE_DIR):
                if not de.is_file():
                    continue
                if not de.name.endswith('.mp3'):
                    continue
                try:
                    st = de.stat()
                except FileNotFoundError:
                    continue
                mtime = st.st_mtime
                size = st.st_size
                path = de.path
                # Remove too-old files immediately
                if TTS_CACHE_MAX_AGE_SECONDS > 0 and mtime < cutoff:
                    try:
                        os.remove(path)
                    except FileNotFoundError:
                        pass
                    continue
                total += size
                entries.append((mtime, size, path))

            # Enforce max bytes (delete oldest first)
            if TTS_CACHE_MAX_BYTES > 0 and total > TTS_CACHE_MAX_BYTES and entries:
                entries.sort(key=lambda x: x[0])
                for mtime, size, path in entries:
                    if total <= TTS_CACHE_MAX_BYTES:
                        break
                    try:
                        os.remove(path)
                        total -= size
                    except FileNotFoundError:
                        pass
        except Exception:
            # Cleanup must never break TTS endpoint.
            pass


def _edge_voice_gender(voice: str) -> str:
    v = (voice or "").lower()
    if "ardi" in v or "male" in v:
        return "male"
    return "female"


def synthesize_google_mp3(text: str, edge_voice_hint: str) -> bytes:
    if texttospeech is None:
        raise RuntimeError("google-cloud-texttospeech not installed")

    gender = _edge_voice_gender(edge_voice_hint)
    voice_name = (GCP_TTS_VOICE_MALE if gender == "male" else GCP_TTS_VOICE_FEMALE)

    client = texttospeech.TextToSpeechClient()
    synthesis_input = texttospeech.SynthesisInput(text=text)
    voice_params = texttospeech.VoiceSelectionParams(
        language_code=GCP_TTS_LANGUAGE_CODE,
        name=voice_name,
    )
    audio_config = texttospeech.AudioConfig(
        audio_encoding=texttospeech.AudioEncoding.MP3,
        speaking_rate=GCP_TTS_SPEAKING_RATE,
        pitch=GCP_TTS_PITCH,
    )

    response = client.synthesize_speech(
        input=synthesis_input,
        voice=voice_params,
        audio_config=audio_config,
    )
    if not response or not getattr(response, "audio_content", None):
        raise RuntimeError("Google TTS returned empty audio")
    return response.audio_content

async def generate_dialog(full_text, save_path, voice):
    communicate = edge_tts.Communicate(full_text, voice)
    await communicate.save(save_path)



@app.route('/generate_audio', methods=['POST', 'OPTIONS'])
def generate_audio():
    if request.method == 'OPTIONS':
        # CORS preflight
        return '', 204
    print("[DEBUG] Masuk generate_audio endpoint", flush=True)
    data = request.get_json()
    if not data or 'text' not in data:
        return jsonify({"error": "Missing 'text' in request body"}), 400

    raw_text = data['text']
    voice = data.get('voice', 'id-ID-GadisNeural')  # default perempuan

    if not isinstance(raw_text, str) or not raw_text.strip():
        return jsonify({"error": "Invalid 'text'"}), 400
    if len(raw_text) > TTS_MAX_TEXT_CHARS:
        return jsonify({"error": f"Text too long (max {TTS_MAX_TEXT_CHARS} chars)."}), 413

    if not isinstance(voice, str) or voice not in TTS_ALLOWED_VOICES:
        voice = 'id-ID-GadisNeural'

    # Revert to plain text (no SSML transforms) to avoid any hidden tags being spoken.
    text = raw_text

    provider = TTS_PROVIDER
    # Fallback silently if google isn't available/configured.
    if provider == 'google' and texttospeech is None:
        provider = 'edge'

    if provider == 'google':
        cache_voice_key = f"google:{GCP_TTS_LANGUAGE_CODE}:{GCP_TTS_VOICE_FEMALE}:{GCP_TTS_VOICE_MALE}:{GCP_TTS_SPEAKING_RATE}:{GCP_TTS_PITCH}:{voice}"
    else:
        cache_voice_key = f"edge:{voice}"

    cache_path = get_cache_path(text, cache_voice_key)

    # Serve from cache if exists and valid
    if os.path.exists(cache_path) and os.path.getsize(cache_path) > 1000:
        maybe_cleanup_cache()
        return send_file(cache_path, mimetype="audio/mpeg", as_attachment=False)

    try:
        print(f"[DEBUG] Request: text={{}}... voice={{}} provider={{}}".format(raw_text[:60], voice, provider), flush=True)
        if provider == 'google':
            audio_bytes = synthesize_google_mp3(text, voice)
            with open(cache_path, 'wb') as f:
                f.write(audio_bytes)
        else:
            # Selalu buat event loop baru di thread Flask
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            print("[DEBUG] Membuat event loop dan mulai generate_dialog", flush=True)
            loop.run_until_complete(generate_dialog(text, cache_path, voice))
            print("[DEBUG] Selesai generate_dialog", flush=True)
        if not os.path.exists(cache_path) or os.path.getsize(cache_path) < 1000:
            print("[ERROR] Audio file gagal dibuat atau terlalu kecil", flush=True)
            with open(os.path.join(TTS_CACHE_DIR, 'tts_error.log'), 'a') as f:
                f.write(f"[AUDIO FAIL] text={raw_text[:60]}... voice={voice}\n")
            return jsonify({"error": "Audio generation failed or file too small."}), 500
        print("[DEBUG] Audio file berhasil dibuat, mengirim file", flush=True)
        maybe_cleanup_cache()
        return send_file(cache_path, mimetype="audio/mpeg", as_attachment=False)
    except Exception as e:
        tb = traceback.format_exc()
        print(f"[EXCEPTION] {str(e)}\n{tb}", flush=True)
        try:
            with open(os.path.join(TTS_CACHE_DIR, 'tts_error.log'), 'a') as f:
                f.write(f"[EXCEPTION] {str(e)}\n{tb}\n")
        except Exception as logerr:
            print(f"[LOGGING ERROR] {logerr}", flush=True)
        return jsonify({"error": str(e)}), 500
    finally:
        try:
            if provider != 'google':
                loop.close()
        except Exception:
            pass

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5003, debug=False, use_reloader=False)