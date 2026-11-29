// FrankFrames — proprietário. Ver LICENSE na raiz.
#include "marker.h"
#include <cstdio>
int main() {
  for (uint32_t i = 0; i < ff::kMarkerLimit; ++i) {
    const auto p = ff::FrameMarker(i);
    const uint32_t value = p[0] | (uint32_t(p[1]) << 8) | (uint32_t(p[2]) << 16);
    if (p[3] != 255 || value == ff::kBackgroundMarker ||
        value != i + (i >= ff::kBackgroundMarker ? 1u : 0u)) return 1;
  }
  if (ff::FrameMarker(16383) == ff::FrameMarker(16384) ||
      ff::FrameMarker(0) == ff::FrameMarker(16384) ||
      ff::FrameMarker(16384) == ff::FrameMarker(16385)) return 2;
  std::puts("sequência RGB24 integral verificada");
}
