from faster_whisper import WhisperModel
import json, sys

model, audio, language = sys.argv[1:]
try:
    engine = WhisperModel(model, device="cuda", compute_type="float16", local_files_only=True, cpu_threads=2)
    segments, _ = engine.transcribe(audio, language=language or None, beam_size=1, word_timestamps=True)
    result = []
    for segment in segments:
        result.append({"start": segment.start, "end": segment.end, "text": segment.text.strip(),
                       "words": [{"start": w.start, "end": w.end, "word": w.word.strip()} for w in (segment.words or [])]})
    print(json.dumps(result, ensure_ascii=False))
except Exception as exc:
    print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
    sys.exit(1)
