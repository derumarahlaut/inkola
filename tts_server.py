import os
from flask import Flask, request, send_file, jsonify
import piper
import wave
import io
from flask_cors import CORS
app = Flask(__name__)
CORS(app, resources={r"/*": {"origins": "*"}})

# --- Configuration ---
# You need to download the Piper voice model files (.onnx and .onnx.json)
# and place them in a directory.
#
# Download voices from: https://huggingface.co/rhasspy/piper-voices/tree/main
#
# Example for Indonesian:
# models/id/id_ID-alba-medium.onnx
# models/id/id_ID-alba-medium.onnx.json

MODEL_DIR = "tts-models"
MODEL_PATH = os.path.join(MODEL_DIR, "vits-piper-id_ID-news_tts-medium/id_ID-news_tts-medium.onnx")
CONFIG_PATH = os.path.join(MODEL_DIR, "vits-piper-id_ID-news_tts-medium/id_ID-news_tts-medium.onnx.json")
CORS(app, resources={r"/*": {"origins": "*"}})

# --- Load Piper Voice ---
voice = None
if os.path.exists(MODEL_PATH) and os.path.exists(CONFIG_PATH):
    try:
        voice = piper.PiperVoice.load(MODEL_PATH, config_path=CONFIG_PATH)
        print("Piper voice model loaded successfully.")
    except Exception as e:
        print(f"Error loading Piper voice model: {e}")
        import json
        try:
            with open(CONFIG_PATH, 'r') as f:
                json.load(f)
        except json.JSONDecodeError as json_err:
            print(f"JSON Decode Error: {json_err}")
        except Exception as file_err:
            print(f"File Error: {file_err}")

else:
    print(f"Model or config not found at the specified paths.")
    print(f"MODEL_PATH: {MODEL_PATH}")
    print(f"CONFIG_PATH: {CONFIG_PATH}")
    print("Please make sure the model files are in the correct directory.")



@app.route('/tts', methods=['POST'])
def tts():
    if not voice:
        print("TTS model failed to load. Please check the model and configuration files.")
        exit(1)

    print("TTS model is loaded: ", bool(voice))  # Log status model
    data = request.get_json()
    if not data or 'text' not in data:
        return jsonify({"error": "Missing 'text' in request body"}), 400

    print("Request data: ", data)  # Log data yang diterima
    text = data['text']
    print("Text to synthesize: ", text)  # Log teks yang akan disintesis

    try:
        audio_stream = io.BytesIO()
        with wave.open(audio_stream, 'wb') as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(voice.config.sample_rate)
            for audio_chunk in voice.synthesize(text):
                wav_file.writeframes(audio_chunk.audio_float_array.tobytes())
        audio_stream.seek(0)
        print("Audio synthesis successful.")  # Tambahkan log ini untuk memeriksa keberhasilan
        
        return send_file(
            audio_stream,
            mimetype="audio/wav",
            as_attachment=False
        )
    except Exception as e:
        print(f"Error during synthesis: {e}")
        return jsonify({"error": "Failed to synthesize speech."}), 500

if __name__ == '__main__':
    # You would run this with a production-ready WSGI server like Gunicorn or Waitress
    # For development:
    app.run(host='0.0.0.0', port=5002, debug=True)
