# FrankFrames — proprietário. Teste opt-in do experimento CUDA, não integrado ao Studio.
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

if len(sys.argv) != 2:
    raise SystemExit("uso: python scripts/bench/test-cuda-audio-eq.py <executável>")
binary = str(Path(sys.argv[1]).resolve())
rate = 48000
frames = rate * 5 + 1
time = np.arange(frames, dtype=np.float64) / rate
left = 0.15 * np.sin(2 * np.pi * 100 * time) + 0.1 * np.sin(2 * np.pi * 1000 * time)
right = 0.15 * np.sin(2 * np.pi * 9000 * time)
signal = np.column_stack((left, right)).astype("<f4")
signal[rate * 2, 0] = 0.95
signal[rate - 1, 1] = 0.4
signal[rate, 1] = -0.4


def coefficients(hz):
    x = np.arange(-64, 65, dtype=np.float64)
    window = np.hanning(129)
    kernel = (2 * hz / rate) * np.sinc(2 * hz / rate * x) * window
    return kernel / kernel.sum()


with tempfile.TemporaryDirectory(prefix="ff-cuda-eq-") as directory:
    root = Path(directory)
    source = root / "input.f32"
    source.write_bytes(signal.tobytes())
    failed = subprocess.run([binary, str(source), str(source), "0", "0", "0"], capture_output=True)
    assert failed.returncode != 0 and source.read_bytes() == signal.tobytes(), "entrada não pode ser sobrescrita"
    invalid = root / "invalid.f32"
    failed = subprocess.run([binary, str(source), str(invalid), "13", "0", "0"], capture_output=True)
    assert failed.returncode != 0 and not invalid.exists(), "ganho inválido deve falhar sem saída"

    def run(name, gains):
        target = root / name
        result = subprocess.run([binary, str(source), str(target), *map(str, gains)], capture_output=True, text=True, check=True)
        return np.fromfile(target, dtype="<f4").reshape(-1, 2), json.loads(result.stdout)

    neutral, neutral_metrics = run("neutral.f32", (0, 0, 0))
    assert neutral.shape == signal.shape
    assert np.array_equal(neutral, signal), "EQ neutro alterou amostras"
    filtered, metrics = run("filtered.f32", (6, 0, -6))
    assert filtered.shape == signal.shape
    low = coefficients(250)
    upper = coefficients(4000)
    expected = np.empty_like(signal, dtype=np.float64)
    for channel in range(2):
        samples = signal[:, channel].astype(np.float64)
        expected[:, channel] = samples + (10 ** (6 / 20) - 1) * np.convolve(samples, low, "same") + (10 ** (-6 / 20) - 1) * (samples - np.convolve(samples, upper, "same"))
    maximum_error = float(np.max(np.abs(filtered - expected)))
    assert maximum_error < 0.00002, f"diferença máxima {maximum_error}"
    assert int(np.argmax(np.abs(filtered[:, 0]))) == rate * 2, "impulso mudou de posição"
    assert metrics["frames"] == frames and neutral_metrics["frames"] == frames
    assert metrics["blocks"] == 6, "último bloco de uma amostra não foi processado"
    assert metrics["device_buffer_bytes"] < 800000, "VRAM de trabalho deveria ser limitada por bloco"
    assert metrics["upload_bytes"] > signal.nbytes and metrics["download_bytes"] == signal.nbytes
    assert np.all(np.isfinite(filtered))
    print(json.dumps({"frames": frames, "max_error": maximum_error, "neutral_exact": True,
                      "impulse_frame": rate * 2, "metrics": metrics}, ensure_ascii=False))
