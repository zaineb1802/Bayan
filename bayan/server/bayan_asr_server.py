"""Bayan local ASR server (optional fallback backend).

Runs faster-whisper (CTranslate2) on your machine and exposes:
  GET  /health      -> {"model": "..."}
  POST /transcribe  -> body: 16 kHz mono 16-bit WAV, returns {"text": "..."}

Usage:
  pip install -r requirements.txt
  python bayan_asr_server.py [--model OdyAsh/faster-whisper-base-ar-quran] [--port 8765] [--device auto]

Then in the extension options choose "Engine: local faster-whisper server".
Only listens on 127.0.0.1.
"""
import argparse
import io
import json
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
from faster_whisper import WhisperModel

MAX_BODY = 20 * 1024 * 1024


def read_wav(data: bytes) -> np.ndarray:
    with wave.open(io.BytesIO(data)) as wav:
        if wav.getsampwidth() != 2 or wav.getframerate() != 16000:
            raise ValueError("expected 16 kHz 16-bit PCM WAV")
        frames = wav.readframes(wav.getnframes())
        audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
        if wav.getnchannels() > 1:
            audio = audio.reshape(-1, wav.getnchannels()).mean(axis=1)
        return audio


def make_handler(model: WhisperModel, model_name: str):
    class Handler(BaseHTTPRequestHandler):
        def _send(self, status: int, payload: dict):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()

        def do_GET(self):
            if self.path == "/health":
                self._send(200, {"model": model_name})
            else:
                self._send(404, {"error": "not found"})

        def do_POST(self):
            if self.path != "/transcribe":
                self._send(404, {"error": "not found"})
                return
            length = int(self.headers.get("Content-Length", 0))
            if length <= 0 or length > MAX_BODY:
                self._send(400, {"error": "missing or oversized body"})
                return
            try:
                audio = read_wav(self.rfile.read(length))
                t0 = time.perf_counter()
                segments, _ = model.transcribe(
                    audio,
                    language="ar",
                    task="transcribe",
                    beam_size=1,
                    vad_filter=False,
                    condition_on_previous_text=False,
                    without_timestamps=True,
                )
                text = " ".join(s.text.strip() for s in segments)
                self._send(200, {"text": text, "ms": round((time.perf_counter() - t0) * 1000)})
            except Exception as error:  # noqa: BLE001 - report any decoding problem to the client
                self._send(400, {"error": str(error)})

        def log_message(self, fmt, *args):
            pass

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", default="OdyAsh/faster-whisper-base-ar-quran")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--device", default="auto", help="auto | cpu | cuda")
    parser.add_argument("--compute-type", default="default", help="e.g. int8, float16")
    args = parser.parse_args()

    model = WhisperModel(args.model, device=args.device, compute_type=args.compute_type)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(model, args.model))
    print(f"Bayan ASR server: {args.model} on http://127.0.0.1:{args.port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
