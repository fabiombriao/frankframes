// FrankFrames — proprietário. Experimento isolado, não integrado ao Studio.
// PCM f32le estéreo a 48 kHz; saída tem exatamente o mesmo número de quadros.
#include <cuda_runtime.h>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <limits>
#include <vector>

constexpr int taps = 129;
constexpr int radius = taps / 2;
constexpr double pi = 3.14159265358979323846;

static void check(cudaError_t value, const char* stage) {
  if (value != cudaSuccess) { std::fprintf(stderr, "%s: %s\n", stage, cudaGetErrorString(value)); std::exit(2); }
}

__global__ void equalize(const float* input, float* output, const float* low, const float* high,
                         size_t frames, float lowDelta, float mid, float highDelta) {
  const size_t sample = static_cast<size_t>(blockIdx.x) * blockDim.x + threadIdx.x;
  if (sample >= frames * 2) return;
  const size_t frame = sample / 2;
  const int channel = static_cast<int>(sample % 2);
  float bass = 0.0f, upper = 0.0f;
  for (int k = 0; k < taps; k++) {
    const long long index = static_cast<long long>(frame) + k - radius;
    if (index >= 0 && static_cast<size_t>(index) < frames) {
      const float value = input[static_cast<size_t>(index) * 2 + channel];
      bass += low[k] * value;
      upper += high[k] * value;
    }
  }
  output[sample] = mid * input[sample] + lowDelta * bass + highDelta * (input[sample] - upper);
}

static std::vector<float> lowpass(double hz) {
  std::vector<float> values(taps);
  double sum = 0;
  for (int i = 0; i < taps; i++) {
    const int x = i - radius;
    const double fc = hz / 48000.0;
    const double sinc = x == 0 ? 2 * fc : std::sin(2 * pi * fc * x) / (pi * x);
    const double window = 0.5 - 0.5 * std::cos(2 * pi * i / (taps - 1));
    values[i] = static_cast<float>(sinc * window);
    sum += values[i];
  }
  for (float& value : values) value = static_cast<float>(value / sum);
  return values;
}

int main(int argc, char** argv) {
  if (argc != 6) { std::fprintf(stderr, "uso: cuda-audio-eq input.f32 output.f32 graves_db medios_db agudos_db\n"); return 1; }
  if (std::ifstream(argv[2], std::ios::binary).good()) { std::fprintf(stderr, "saída já existe; escolha outro caminho\n"); return 1; }
  float gain[3];
  for (int i = 0; i < 3; i++) {
    char* end = nullptr; const double db = std::strtod(argv[i + 3], &end);
    if (!end || end == argv[i + 3] || *end || !std::isfinite(db) || db < -12 || db > 12) { std::fprintf(stderr, "ganhos devem estar entre -12 e 12 dB\n"); return 1; }
    gain[i] = static_cast<float>(std::pow(10.0, db / 20.0));
  }
  std::ifstream in(argv[1], std::ios::binary | std::ios::ate);
  if (!in) { std::fprintf(stderr, "entrada inacessível\n"); return 1; }
  const auto size = in.tellg();
  if (size <= 0 || size > 512LL * 1024 * 1024 || size % 8 != 0) { std::fprintf(stderr, "PCM estéreo inválido ou acima de 512 MiB\n"); return 1; }
  std::vector<float> audio(static_cast<size_t>(size) / sizeof(float));
  in.seekg(0); in.read(reinterpret_cast<char*>(audio.data()), size);
  if (!in) { std::fprintf(stderr, "leitura incompleta\n"); return 1; }
  for (float value : audio) if (!std::isfinite(value)) { std::fprintf(stderr, "amostra não finita\n"); return 1; }
  const size_t frames = audio.size() / 2, bytes = audio.size() * sizeof(float);
  const auto low = lowpass(250), high = lowpass(4000);
  float *dIn = nullptr, *dOut = nullptr, *dLow = nullptr, *dHigh = nullptr;
  check(cudaMalloc(&dIn, bytes), "cudaMalloc input"); check(cudaMalloc(&dOut, bytes), "cudaMalloc output");
  check(cudaMalloc(&dLow, taps * sizeof(float)), "cudaMalloc low"); check(cudaMalloc(&dHigh, taps * sizeof(float)), "cudaMalloc high");
  cudaEvent_t begin, uploaded, computed, downloaded;
  check(cudaEventCreate(&begin), "event"); check(cudaEventCreate(&uploaded), "event");
  check(cudaEventCreate(&computed), "event"); check(cudaEventCreate(&downloaded), "event");
  check(cudaEventRecord(begin), "event start");
  check(cudaMemcpy(dIn, audio.data(), bytes, cudaMemcpyHostToDevice), "upload");
  check(cudaMemcpy(dLow, low.data(), taps * sizeof(float), cudaMemcpyHostToDevice), "upload low");
  check(cudaMemcpy(dHigh, high.data(), taps * sizeof(float), cudaMemcpyHostToDevice), "upload high");
  check(cudaEventRecord(uploaded), "event upload");
  equalize<<<static_cast<unsigned>((audio.size() + 255) / 256), 256>>>(dIn, dOut, dLow, dHigh, frames, gain[0] - gain[1], gain[1], gain[2] - gain[1]);
  check(cudaGetLastError(), "kernel"); check(cudaEventRecord(computed), "event kernel");
  check(cudaMemcpy(audio.data(), dOut, bytes, cudaMemcpyDeviceToHost), "download");
  check(cudaEventRecord(downloaded), "event download"); check(cudaEventSynchronize(downloaded), "sync");
  float uploadMs, kernelMs, downloadMs;
  check(cudaEventElapsedTime(&uploadMs, begin, uploaded), "upload time");
  check(cudaEventElapsedTime(&kernelMs, uploaded, computed), "kernel time");
  check(cudaEventElapsedTime(&downloadMs, computed, downloaded), "download time");
  std::ofstream out(argv[2], std::ios::binary | std::ios::trunc);
  if (!out) { std::fprintf(stderr, "saída inacessível\n"); return 1; }
  out.write(reinterpret_cast<const char*>(audio.data()), bytes); out.close();
  if (!out) { std::fprintf(stderr, "escrita incompleta\n"); return 1; }
  std::printf("{\"frames\":%zu,\"upload_bytes\":%zu,\"download_bytes\":%zu,\"upload_ms\":%.3f,\"kernel_ms\":%.3f,\"download_ms\":%.3f}\n", frames, bytes + 2 * taps * sizeof(float), bytes, uploadMs, kernelMs, downloadMs);
  cudaEventDestroy(begin); cudaEventDestroy(uploaded); cudaEventDestroy(computed); cudaEventDestroy(downloaded);
  cudaFree(dIn); cudaFree(dOut); cudaFree(dLow); cudaFree(dHigh);
}
