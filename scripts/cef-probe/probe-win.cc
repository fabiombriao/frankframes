// FrankFrames — proprietário. Ver LICENSE na raiz.
#include <windows.h>
#include <d3d11_1.h>
#include <wrl/client.h>

#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <cstdlib>
#include <string>
#include <thread>

#include "include/cef_app.h"
#include "include/cef_client.h"
#include "vulkan-pixel-win.h"
#include "marker.h"

using Microsoft::WRL::ComPtr;
using Clock = std::chrono::steady_clock;
constexpr int kMarkerRows = 4;

double Milliseconds(Clock::duration duration) {
  return std::chrono::duration<double, std::milli>(duration).count();
}

struct CaptureProfile {
  int seeks = 0;
  int copies = 0;
  int stale = 0;
  double seek_ms = 0;
  double settle_ms = 0;
  double inspect_ms = 0;
  double paint_wait_ms = 0;
  double d3d_ms = 0;
  double vulkan_copy_ms = 0;
  double fence_wait_ms = 0;
  double filter_encode_ms = 0;
  double drain_ms = 0;
};

class GpuApp : public CefApp {
 public:
  void OnBeforeCommandLineProcessing(const CefString&, CefRefPtr<CefCommandLine> command) override {
    command->AppendSwitchWithValue("use-angle", "d3d11");
    command->AppendSwitchWithValue("force-device-scale-factor", "1");
    command->AppendSwitchWithValue("force-color-profile", "srgb");
    command->AppendSwitch("disable-background-timer-throttling");
    command->AppendSwitch("disable-renderer-backgrounding");
    command->AppendSwitch("disable-extensions");
    command->AppendSwitch("disable-component-extensions-with-background-pages");
    command->AppendSwitch("disable-component-update");
  }
 private:
  IMPLEMENT_REFCOUNTING(GpuApp);
};

class Probe : public CefClient, public CefRenderHandler, public CefLifeSpanHandler,
              public CefLoadHandler, public CefDisplayHandler {
 public:
  Probe(int width, int height, int total, AVRational time_base, int64_t start_frame)
      : width_(width), height_(height), total_(total), start_frame_(start_frame), time_base_(time_base),
        step_ms_(1000.0 * av_q2d(time_base)) {}

  void SetRenderPlan(ff::RenderPlan plan) {
    background_pending_ = plan.background;
    native_render_ = true;
    vulkan_.SetRenderPlan(std::move(plan));
  }

  void SetScan() { scan_ = true; }

  bool InitGpu() {
    ComPtr<ID3D11Device> device;
    const HRESULT hr = D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr,
        D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0, D3D11_SDK_VERSION,
        device.GetAddressOf(), nullptr, context_.GetAddressOf());
    if (FAILED(hr)) return Error("D3D11CreateDevice", hr);
    const HRESULT query = device.As(&device_);
    return SUCCEEDED(query) || Error("ID3D11Device1", query);
  }

  CefRefPtr<CefRenderHandler> GetRenderHandler() override { return this; }
  CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
  CefRefPtr<CefLoadHandler> GetLoadHandler() override { return this; }
  CefRefPtr<CefDisplayHandler> GetDisplayHandler() override { return this; }

  void GetViewRect(CefRefPtr<CefBrowser>, CefRect& bounds) override {
    bounds = CefRect(0, 0, width_, height_ + kMarkerRows);
  }

  void OnAfterCreated(CefRefPtr<CefBrowser> browser) override { browser_ = browser; }
  void OnBeforeClose(CefRefPtr<CefBrowser>) override { browser_ = nullptr; }

  void OnLoadEnd(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame> frame, int status) override {
    if (!frame->IsMain()) return;
    if (trace_) std::fprintf(stderr, "CEF carregou HTTP %d, fundo=%d scan=%d\n", status, background_pending_, scan_);
    if (status >= 400) {
      Error("HTTP", status);
      return;
    }
    const std::string wait = background_pending_ ? "await (window.__ffCefBackgroundReady ?? Promise.resolve());" : "await window.__ffProbeComposition.__ff.ready;";
    frame->ExecuteJavaScript(
        "(async()=>{try{window.__ffProbeComposition=document.getElementById('composition').contentWindow;" + wait +
        "const mark=document.createElement('div');mark.id='ff-cef-probe-mark';"
        "mark.style='position:fixed;bottom:0;left:1px;width:1px;height:4px;pointer-events:none';"
        "document.documentElement.appendChild(mark);"
        "const alpha=mark.cloneNode();alpha.removeAttribute('id');alpha.style.left='2px';"
        "alpha.style.background='rgb(192 96 48 / 0.5)';document.documentElement.appendChild(alpha);"
        "document.title='ff:ready';}catch(e){document.title='ff:error:'+e.message;}})()",
        frame->GetURL(), 0);
  }

  void OnTitleChange(CefRefPtr<CefBrowser>, const CefString& title) override {
    std::string value = title.ToString();
    if (profiling_ && value.rfind("ff:profile:", 0) == 0) {
      double seek, settle, inspect;
      const size_t split = value.find(';');
      if (split == std::string::npos ||
          std::sscanf(value.c_str(), "ff:profile:%lf:%lf:%lf", &seek, &settle, &inspect) != 3 ||
          !std::isfinite(seek) || !std::isfinite(settle) || !std::isfinite(inspect) ||
          seek < 0 || settle < 0 || inspect < 0) {
        std::fputs("perfil CEF inválido\n", stderr);
        failed_ = true;
        return;
      }
      ++profile_.seeks;
      profile_.seek_ms += seek;
      profile_.settle_ms += settle;
      profile_.inspect_ms += inspect;
      value.erase(0, split + 1);
    }
    if (trace_ && !scan_ && captured_ < 12) std::fprintf(stderr, "CEF title %s\n", value.c_str());
    const std::string metadata = "ff:meta:" + std::to_string(captured_) + ":";
    if (value == "ff:ready") {
      if (background_pending_) RequestPaint();
      else Seek();
    } else if (!background_pending_ && value == "ff:reuse:" + std::to_string(captured_)) {
      Filter(false);
    } else if (!background_pending_ && value == "ff:seek:" + std::to_string(captured_)) {
      RequestPaint();
    } else if (scan_ && value.rfind(metadata, 0) == 0) {
      std::printf("meta %d %s\n", captured_, value.c_str() + metadata.size());
      std::fflush(stdout);
      ++captured_;
      last_capture_ = Clock::now();
      if (!Done()) Seek();
    } else if (value.rfind("ff:error:", 0) == 0) {
      std::fprintf(stderr, "%s\n", value.c_str());
      failed_ = true;
    }
  }

  void OnPaint(CefRefPtr<CefBrowser>, PaintElementType type, const RectList&, const void*, int, int) override {
    if (type != PET_VIEW) return;
    ++software_;
    std::fprintf(stderr, "CEF devolveu pixels de software em vez de textura compartilhada\n");
    failed_ = true;
  }

  void OnAcceleratedPaint(CefRefPtr<CefBrowser>, PaintElementType type, const RectList&,
                          const CefAcceleratedPaintInfo& info) override {
    ++painted_;
    if (type != PET_VIEW || !paint_pending_ || Done()) return;
    const auto arrived = profiling_ ? Clock::now() : Clock::time_point{};
    ComPtr<ID3D11Texture2D> texture;
    const HRESULT opened = device_->OpenSharedResource1(info.shared_texture_handle, IID_PPV_ARGS(&texture));
    if (FAILED(opened)) {
      Error("OpenSharedResource1", opened);
      return;
    }
    D3D11_TEXTURE2D_DESC desc = {};
    texture->GetDesc(&desc);
    if (desc.Width != static_cast<UINT>(width_) || desc.Height != static_cast<UINT>(height_ + kMarkerRows) ||
        desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM) {
      Error("formato da textura CEF", E_INVALIDARG);
      return;
    }
    if (!owned_ && !InitSharedTexture(desc)) return;
    const HRESULT acquired = mutex_->AcquireSync(0, 1000);
    if (acquired != S_OK) {
      Error("AcquireSync D3D11", acquired);
      return;
    }
    context_->CopyResource(owned_.Get(), texture.Get());
    const HRESULT released = mutex_->ReleaseSync(1);
    if (FAILED(released)) {
      Error("ReleaseSync D3D11", released);
      return;
    }
    context_->Flush();
    const auto copied = profiling_ ? Clock::now() : Clock::time_point{};
    if (profiling_) profile_.d3d_ms += Milliseconds(copied - arrived);
    VulkanPixelProbe::Markers markers;
    try {
      markers = vulkan_.CopyFrame(profiling_ ? &profile_.fence_wait_ms : nullptr);
      if (profiling_) {
        ++profile_.copies;
        profile_.vulkan_copy_ms += Milliseconds(Clock::now() - copied);
      }
    } catch (const std::exception& e) {
      std::fprintf(stderr, "leitura Vulkan: %s\n", e.what());
      failed_ = true;
      return;
    }
    if (markers.seek != ExpectedPixel()) {
      if (profiling_) ++profile_.stale;
      std::fprintf(stderr, "pintura anterior ao seek %d: BGRA %u %u %u %u\n", captured_,
                   markers.seek[0], markers.seek[1], markers.seek[2], markers.seek[3]);
      return;
    }
    if (profiling_) profile_.paint_wait_ms += Milliseconds(arrived - paint_requested_);
    const auto [blue, green, red, alpha] = markers.alpha;
    if (blue != 24 || green != 48 || red != 96 || (alpha != 127 && alpha != 128)) {
      std::fprintf(stderr, "alfa da textura CEF inesperado: BGRA %u %u %u %u\n",
                   markers.alpha[0], markers.alpha[1], markers.alpha[2], markers.alpha[3]);
      failed_ = true;
      return;
    }
    if (!native_render_ || (trace_ && captured_ < 16)) std::printf("frame %d Vulkan %dx%d BGRA %u %u %u %u\n", captured_, width_, height_,
                                    markers.seek[0], markers.seek[1], markers.seek[2], markers.seek[3]);
    Filter(true);
  }

  void BeginFrame() {
    if (browser_ && !Done()) {
      ++ticks_;
      browser_->GetHost()->SendExternalBeginFrame();
    }
  }

  void Close() { if (browser_) browser_->GetHost()->CloseBrowser(true); }
  bool Closed() const { return !browser_; }
  bool Done() const { return captured_ == total_ || failed_; }
  bool Succeeded() const { return captured_ == total_ && !failed_ && software_ == 0; }
  int software_frames() const { return software_; }
  int captured() const { return captured_; }
  int textures() const { return textures_; }
  void ReportProfile() const {
    if (!profiling_) return;
    static_assert(sizeof(VulkanPixelProbe::Markers) == 8);
    std::printf("perfil-cef phase=%s seeks=%d copies=%d stale=%d marker_bytes=%lld "
                "seek_ms=%.3f settle_ms=%.3f inspect_ms=%.3f paint_wait_ms=%.3f d3d_ms=%.3f "
                "vulkan_copy_ms=%.3f fence_wait_ms=%.3f filter_encode_ms=%.3f drain_ms=%.3f\n",
                scan_ ? "scan" : "encode", profile_.seeks, profile_.copies, profile_.stale,
                static_cast<long long>(profile_.copies * sizeof(VulkanPixelProbe::Markers)),
                profile_.seek_ms, profile_.settle_ms, profile_.inspect_ms, profile_.paint_wait_ms,
                profile_.d3d_ms, profile_.vulkan_copy_ms, profile_.fence_wait_ms, profile_.filter_encode_ms,
                profile_.drain_ms);
  }
  bool TimedOut() const { return Clock::now() - last_capture_ >= std::chrono::seconds(30); }
  void ReportTimeout() const {
    std::fprintf(stderr, "CEF sem quadro novo: frame %d, fundo=%d, scan=%d, BeginFrames=%d, paints=%d, aguardando=%d\n",
                 captured_, background_pending_, scan_, ticks_, painted_, paint_pending_);
  }
  void Finish() {
    if (!Succeeded() || scan_) return;
    try {
      const auto started = profiling_ ? Clock::now() : Clock::time_point{};
      vulkan_.Finish(captured_);
      if (profiling_) profile_.drain_ms += Milliseconds(Clock::now() - started);
      std::printf("libplacebo Vulkan=%d\n", captured_);
    } catch (const std::exception& e) {
      std::fprintf(stderr, "drenagem libplacebo: %s\n", e.what());
      failed_ = true;
    }
  }

 private:
  void Filter(bool new_texture) {
    try {
      const auto started = profiling_ ? Clock::now() : Clock::time_point{};
      if (background_pending_) {
        vulkan_.BackgroundFrame();
        background_pending_ = false;
        paint_pending_ = false;
        last_capture_ = Clock::now();
        std::puts("fundo HTML Vulkan=1");
        auto frame = browser_->GetMainFrame();
        frame->ExecuteJavaScript("document.getElementById('ff-cef-background').remove();"
                                 "document.getElementById('composition').style.visibility='visible';",
                                 frame->GetURL(), 0);
        Seek();
        return;
      }
      vulkan_.FilterFrame(captured_);
      if (profiling_) profile_.filter_encode_ms += Milliseconds(Clock::now() - started);
    } catch (const std::exception& e) {
      std::fprintf(stderr, "entrada libplacebo no frame %d: %s\n", captured_, e.what());
      failed_ = true;
      return;
    }
    if (new_texture) ++textures_;
    std::fflush(stdout);
    ++captured_;
    last_capture_ = Clock::now();
    paint_pending_ = false;
    if (!Done()) Seek();
  }

  std::array<uint8_t, 4> ExpectedPixel() const {
    if (background_pending_) return {201, 204, 43, 255};
    return ff::FrameMarker(static_cast<uint32_t>(captured_));
  }

  void RequestPaint() {
    paint_pending_ = true;
    if (profiling_) paint_requested_ = Clock::now();
    auto frame = browser_->GetMainFrame();
    const auto marker = ExpectedPixel();
    const std::string color = "rgb(" + std::to_string(marker[2]) + "," +
        std::to_string(marker[1]) + "," + std::to_string(marker[0]) + ")";
    frame->ExecuteJavaScript(
        std::string("document.getElementById('ff-cef-probe-mark').style.background='") + color + "'",
        frame->GetURL(), 0);
  }

  bool InitSharedTexture(D3D11_TEXTURE2D_DESC desc) {
    desc.Usage = D3D11_USAGE_DEFAULT;
    desc.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    desc.CPUAccessFlags = 0;
    desc.MiscFlags = D3D11_RESOURCE_MISC_SHARED_NTHANDLE | D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX;
    HRESULT hr = device_->CreateTexture2D(&desc, nullptr, owned_.GetAddressOf());
    if (FAILED(hr)) return Error("CreateTexture2D", hr);
    hr = owned_.As(&mutex_);
    if (FAILED(hr)) return Error("IDXGIKeyedMutex", hr);
    ComPtr<IDXGIDevice> dxgi_device;
    hr = device_.As(&dxgi_device);
    if (FAILED(hr)) return Error("IDXGIDevice", hr);
    ComPtr<IDXGIAdapter> adapter;
    hr = dxgi_device->GetAdapter(adapter.GetAddressOf());
    if (FAILED(hr)) return Error("GetAdapter", hr);
    DXGI_ADAPTER_DESC adapter_desc{};
    hr = adapter->GetDesc(&adapter_desc);
    if (FAILED(hr)) return Error("GetDesc", hr);
    ComPtr<IDXGIResource1> resource;
    hr = owned_.As(&resource);
    if (FAILED(hr)) return Error("IDXGIResource1", hr);
    HANDLE handle = nullptr;
    hr = resource->CreateSharedHandle(nullptr, DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE, nullptr, &handle);
    if (FAILED(hr)) return Error("CreateSharedHandle", hr);
    try {
      vulkan_.Import(handle, adapter_desc.AdapterLuid, desc.Width, desc.Height,
                    static_cast<uint32_t>(height_), time_base_);
    } catch (const std::exception& e) {
      std::fprintf(stderr, "importação Vulkan: %s\n", e.what());
      failed_ = true;
    }
    CloseHandle(handle);
    return !failed_;
  }

  bool Error(const char* operation, HRESULT value) {
    std::fprintf(stderr, "%s 0x%08lx\n", operation, static_cast<unsigned long>(value));
    failed_ = true;
    return false;
  }

  void Seek() {
    auto frame = browser_->GetMainFrame();
    char timestamp[32]{};
    std::snprintf(timestamp, sizeof(timestamp), "%.17g", step_ms_ * (static_cast<double>(start_frame_) + captured_));
    const std::string deliver = scan_
        ? "delete state.signature;send('ff:meta:" + std::to_string(captured_) + ":'+JSON.stringify(state));"
        : "const same=state.signature!==undefined&&state.signature===window.__ffCefProbeSignature;"
          "window.__ffCefProbeSignature=state.signature;"
          "send((same?'ff:reuse:':'ff:seek:')+" + std::to_string(captured_) + ");";
    // O snapshot de estilos faz o flush de layout. Só a entrega de uma textura precisa do paint.
    const char* paint = scan_ ? "" : "if(!window.__ffCefDeferSettle&&window.__ffCefSettleFrames!==0)await page.__ff.settle(window.__ffCefSettleFrames===1);";
    const char* deferred_paint = scan_ ? "" :
        "if(window.__ffCefDeferSettle&&!(state.signature!==undefined&&state.signature===window.__ffCefProbeSignature)"
        "&&window.__ffCefSettleFrames!==0)await page.__ff.settle(window.__ffCefSettleFrames===1);";
    // performance.now() da página é virtual. PerformanceMark mede o relógio nativo.
    const char* start = profiling_
        ? "const now=()=>{const ms=performance.mark('ff-cef-profile').startTime;"
          "performance.clearMarks('ff-cef-profile');return ms;};const start=now();" : "";
    const char* sought = profiling_ ? "const sought=now();" : "";
    const char* inspect = profiling_ ? "const inspect=now();" : "";
    const char* deferred_start = profiling_ ? "const deferredStart=now();" : "";
    const char* deferred_end = profiling_ ? "const deferredMs=now()-deferredStart;" : "";
    const char* send = profiling_
        ? "const done=now();const prefix='ff:profile:'+(sought-start)+':'+(inspect-sought+deferredMs)+':'+(done-inspect-deferredMs)+';';"
          "const send=(title)=>document.title=prefix+title;"
        : "const send=(title)=>document.title=title;";
    frame->ExecuteJavaScript(
        std::string("(async()=>{try{const page=window.__ffProbeComposition;await page.__ff.ready;") + start +
        "await page.__ff.seek(" + timestamp + ");" + sought + paint + inspect +
        "const state=await page.__ffCefProbeInspect();if(state.error)throw Error(state.error);" + deferred_start + deferred_paint + deferred_end + send + deliver +
        "}catch(e){document.title='ff:error:'+e.message;}})()", frame->GetURL(), 0);
  }

  const int width_;
  const int height_;
  const int total_;
  const int64_t start_frame_;
  const AVRational time_base_;
  const double step_ms_;
  CefRefPtr<CefBrowser> browser_;
  ComPtr<ID3D11Device1> device_;
  ComPtr<ID3D11DeviceContext> context_;
  ComPtr<ID3D11Texture2D> owned_;
  ComPtr<IDXGIKeyedMutex> mutex_;
  VulkanPixelProbe vulkan_;
  Clock::time_point last_capture_ = Clock::now();
  int captured_ = 0;
  int textures_ = 0;
  int software_ = 0;
  int ticks_ = 0;
  bool paint_pending_ = false;
  int painted_ = 0;
  bool failed_ = false;
  bool native_render_ = false;
  bool background_pending_ = false;
  bool scan_ = false;
  Clock::time_point paint_requested_{};
  CaptureProfile profile_;
  const bool profiling_ = GetEnvironmentVariableW(L"FRANKFRAMES_CEF_PROFILE", nullptr, 0) != 0;
  const bool trace_ = GetEnvironmentVariableW(L"FRANKFRAMES_CEF_TRACE", nullptr, 0) != 0;

  IMPLEMENT_REFCOUNTING(Probe);
};

int main(int argc, char** argv) {
  const CefMainArgs args(GetModuleHandle(nullptr));
  CefRefPtr<GpuApp> app = new GpuApp();
  const int sub = CefExecuteProcess(args, app, nullptr);
  if (sub >= 0) return sub;
  if (argc == 2 && std::string(argv[1]) == "--ff-capabilities") {
    std::puts("FF_CEF_MARKER_RGB24_V1");
    std::puts("FF_CEF_HTML_ONLY_V1");
    std::puts("FF_CEF_BACKGROUND_READY_V1");
    std::puts("FF_CEF_DEFER_SETTLE_V1");
    std::puts("FF_CEF_ISOLATED_ROOT_V1");
    return 0;
  }
  if (argc != 7 && argc != 8 && argc != 9) {
    std::fprintf(stderr, "ff-cef-probe URL largura altura frames fps-num fps-den [cef.plan|--scan] [frame-inicial]\n");
    return 2;
  }
  const int width = std::atoi(argv[2]), height = std::atoi(argv[3]), count = std::atoi(argv[4]);
  const int num = std::atoi(argv[5]), den = std::atoi(argv[6]);
  if (width < 4 || height < 4 || count <= 0 || static_cast<uint32_t>(count) > ff::kMarkerLimit || num <= 0 || den <= 0) return 2;

  const int64_t start_frame = argc == 9 ? std::strtoll(argv[8], nullptr, 10) : 0;
  if (start_frame < 0) return 2;
  std::printf("frame-inicial=%lld\n", static_cast<long long>(start_frame));

  CefSettings settings;
  // Cada execução tem uma raiz própria; o diretório de trabalho é removido pelo produtor
  // somente após o supervisor confirmar o encerramento dos processos CEF.
  wchar_t current_directory[32768];
  const DWORD current_length = GetCurrentDirectoryW(static_cast<DWORD>(_countof(current_directory)), current_directory);
  if (current_length == 0 || current_length >= _countof(current_directory)) {
    std::fprintf(stderr, "não foi possível resolver o diretório de trabalho do CEF\n");
    return 3;
  }
  const std::wstring cache_root = std::wstring(current_directory, current_length) + L"\\cef-root-" +
      std::to_wstring(GetCurrentProcessId()) + L"-" + std::to_wstring(GetTickCount64());
  if (!CreateDirectoryW(cache_root.c_str(), nullptr)) {
    std::fprintf(stderr, "não foi possível criar raiz isolada do CEF: %lu\n", GetLastError());
    return 3;
  }
  CefString(&settings.root_cache_path) = cache_root;
  settings.no_sandbox = true;
  settings.windowless_rendering_enabled = true;
  settings.background_color = 0;
  settings.log_severity = LOGSEVERITY_WARNING;
  if (!CefInitialize(args, settings, app, nullptr)) return 3;

  CefRefPtr<Probe> probe = new Probe(width, height, count, {den, num}, start_frame);
  if (argc >= 8) {
    try {
      if (std::string(argv[7]) == "--scan") probe->SetScan();
      else probe->SetRenderPlan(ff::LoadRenderPlan(argv[7]));
    } catch (const std::exception& e) {
      std::fprintf(stderr, "%s\n", e.what());
      CefShutdown();
      return 2;
    }
  }
  if (!probe->InitGpu()) { CefShutdown(); return 4; }
  CefWindowInfo window;
  window.SetAsWindowless(nullptr);
  window.shared_texture_enabled = true;
  window.external_begin_frame_enabled = true;
  CefBrowserSettings browser_settings;
  browser_settings.windowless_frame_rate = 60;
  if (!CefBrowserHost::CreateBrowserSync(window, probe, argv[1], browser_settings, nullptr, nullptr)) {
    CefShutdown();
    return 5;
  }

  const auto start = Clock::now();
  auto next = start;
  while (!probe->Done() && !probe->TimedOut()) {
    CefDoMessageLoopWork();
    const auto now = Clock::now();
    if (now >= next) {
      probe->BeginFrame();
      next = now + std::chrono::milliseconds(16);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  if (!probe->Done()) probe->ReportTimeout();
  probe->Finish();
  const double seconds = std::chrono::duration<double>(Clock::now() - start).count();
  probe->Close();
  const auto closed_deadline = Clock::now() + std::chrono::seconds(5);
  while (!probe->Closed() && Clock::now() < closed_deadline) {
    CefDoMessageLoopWork();
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  if (!probe->Closed()) return 6;
  CefShutdown();
  probe->ReportProfile();
  std::printf("frames=%d texturas=%d software=%d segundos=%.3f\n",
              probe->captured(), probe->textures(), probe->software_frames(), seconds);
  return probe->Succeeded() ? 0 : 7;
}
