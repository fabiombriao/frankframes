import json, sys

try:
    from faster_whisper import WhisperModel
    model, audio, language = sys.argv[1:]
    engine = WhisperModel(model, device="cuda", compute_type="float16", local_files_only=True, cpu_threads=2)
    segments, _ = engine.transcribe(audio, language=language or None, beam_size=1, word_timestamps=True)
    print("[", end="", flush=True)
    first = True
    for segment in segments:
        row = {"start": segment.start, "end": segment.end, "text": segment.text.strip(),
               "words": [{"start": w.start, "end": w.end, "word": w.word.strip()} for w in (segment.words or [])]}
        print(("" if first else ",") + json.dumps(row, ensure_ascii=False), end="", flush=True)
        first = False
    print("]")
except Exception:
    print("Faster Whisper: erro de inicialização ou inferência.", file=sys.stderr)
    sys.exit(1)
