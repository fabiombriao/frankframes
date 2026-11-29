#include <windows.h>
#include <d3d11_1.h>
#include <dxgi1_2.h>
#include <wrl/client.h>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <vector>
using Microsoft::WRL::ComPtr;
void check(HRESULT hr, const char* what) { if (FAILED(hr)) { std::fprintf(stderr, "%s: 0x%08lx\n", what, hr); throw std::runtime_error(what); } }
int main(int argc, char** argv) { try {
  if (argc > 2 || (argc == 2 && std::strcmp(argv[1], "--wrong-slice") != 0)) throw std::runtime_error("invalid argument");
  bool wrong = argc == 2;
  ComPtr<ID3D11Device> a, b; ComPtr<ID3D11DeviceContext> ca, cb;
  check(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,0,nullptr,0,D3D11_SDK_VERSION,&a,nullptr,&ca),"device A");
  ComPtr<IDXGIDevice> dx; ComPtr<IDXGIAdapter> adapter; check(a.As(&dx),"DXGI device"); check(dx->GetAdapter(&adapter),"adapter");
  DXGI_ADAPTER_DESC ad{}; check(adapter->GetDesc(&ad),"adapter desc"); std::wprintf(L"GPU: %ls\n",ad.Description);
  check(D3D11CreateDevice(adapter.Get(),D3D_DRIVER_TYPE_UNKNOWN,nullptr,0,nullptr,0,D3D11_SDK_VERSION,&b,nullptr,&cb),"device B");
  D3D11_TEXTURE2D_DESC d{}; d.Width=64; d.Height=64; d.MipLevels=1; d.ArraySize=2; d.Format=DXGI_FORMAT_NV12; d.SampleDesc.Count=1; d.Usage=D3D11_USAGE_DEFAULT;
  ComPtr<ID3D11Texture2D> src, shared, opened, staging; check(a->CreateTexture2D(&d,nullptr,&src),"source array NV12");
  d.ArraySize=1; d.BindFlags=D3D11_BIND_SHADER_RESOURCE; d.MiscFlags=D3D11_RESOURCE_MISC_SHARED_NTHANDLE|D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX;
  check(a->CreateTexture2D(&d,nullptr,&shared),"shared NV12"); D3D11_TEXTURE2D_DESC actual{}; shared->GetDesc(&actual); if(actual.Format!=DXGI_FORMAT_NV12 || actual.ArraySize!=1) throw std::runtime_error("shared format");
  ComPtr<IDXGIResource1> resource; check(shared.As(&resource),"resource1"); HANDLE handle=nullptr; check(resource->CreateSharedHandle(nullptr,DXGI_SHARED_RESOURCE_READ|DXGI_SHARED_RESOURCE_WRITE,nullptr,&handle),"share handle");
  ComPtr<ID3D11Device1> b1; check(b.As(&b1),"device1"); HRESULT hr=b1->OpenSharedResource1(handle,IID_PPV_ARGS(&opened)); CloseHandle(handle); check(hr,"open shared");
  ComPtr<IDXGIKeyedMutex> ma,mb; check(shared.As(&ma),"mutex A"); check(opened.As(&mb),"mutex B");
  d.Width=2; d.Height=2; d.BindFlags=0; d.MiscFlags=0; d.Usage=D3D11_USAGE_STAGING; d.CPUAccessFlags=D3D11_CPU_ACCESS_READ; check(b->CreateTexture2D(&d,nullptr,&staging),"diagnostic staging");
  for (unsigned round=0;round<12;round++) {
    unsigned slice=round%2; unsigned char y=static_cast<unsigned char>(32+round), u=static_cast<unsigned char>(80+round), v=static_cast<unsigned char>(160+round);
    for(unsigned i=0;i<2;i++) { std::vector<unsigned char> bytes(64*64*3/2, static_cast<unsigned char>(i==slice?y:220)); for(unsigned j=64*64;j<bytes.size();j+=2) {bytes[j]=i==slice?u:10; bytes[j+1]=i==slice?v:20;} ca->UpdateSubresource(src.Get(),i,nullptr,bytes.data(),64,0); }
    if (ma->AcquireSync(0,5000) != S_OK) throw std::runtime_error("acquire producer timeout or error"); ca->CopySubresourceRegion(shared.Get(),0,0,0,0,src.Get(),wrong ? 1-slice : slice,nullptr); check(ma->ReleaseSync(1),"release producer");
    if (mb->AcquireSync(1,5000) != S_OK) throw std::runtime_error("acquire consumer timeout or error"); D3D11_BOX box{0,0,0,2,2,1}; cb->CopySubresourceRegion(staging.Get(),0,0,0,0,opened.Get(),0,&box);
    D3D11_MAPPED_SUBRESOURCE map{}; check(cb->Map(staging.Get(),0,D3D11_MAP_READ,0,&map),"map diagnostic"); auto p=static_cast<unsigned char*>(map.pData); bool ok=p[0]==y && p[1]==y && p[map.RowPitch]==y && p[map.RowPitch+1]==y && p[map.RowPitch*2]==u && p[map.RowPitch*2+1]==v; cb->Unmap(staging.Get(),0); check(mb->ReleaseSync(0),"release consumer"); if(!ok) throw std::runtime_error("NV12 diagnostic mismatch");
  }
  std::puts("PASS: 12 copies, alternating array slices, shared NV12, keyed mutex, 6 diagnostic bytes per copy"); return 0;
} catch(const std::exception& e) { std::fprintf(stderr,"FAIL: %s\n",e.what()); return 1; } }
