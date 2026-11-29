// FrankFrames — proprietário. Ver LICENSE na raiz.
#pragma once
#include <array>
#include <cstdint>

namespace ff {
constexpr uint32_t kMarkerLimit = 16777215;
constexpr uint32_t kBackgroundMarker = 201u | (204u << 8) | (43u << 16);
constexpr std::array<uint8_t, 4> FrameMarker(uint32_t frame) {
  const uint32_t value = frame + (frame >= kBackgroundMarker ? 1u : 0u);
  return {static_cast<uint8_t>(value), static_cast<uint8_t>(value >> 8),
          static_cast<uint8_t>(value >> 16), 255};
}
}
