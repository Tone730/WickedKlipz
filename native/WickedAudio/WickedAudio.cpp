// WickedAudio — clean-room WASAPI loopback helper for Wicked Clips.
//
// Written from scratch against the public Windows Core Audio APIs. It replaces
// a recovered binary that had no source in this repo, so the helper can be
// built in CI from this file alone and nobody ever uploads a binary by hand.
//
// Protocol (consumed by app/main.js):
//   WickedAudio.exe devices
//       Prints one JSON object to stdout:
//       {"devices":[{"id":"<endpoint id>","name":"<friendly name>","default":true|false}]}
//   WickedAudio.exe capture <endpoint-id|default>
//       Writes raw interleaved float32 PCM, 48000 Hz, 2 channels, to stdout
//       until killed or stdout breaks. Silence is emitted on a steady clock
//       when the endpoint is idle, so downstream FFmpeg timestamps never stall.
//
// Exit codes: 0 clean, 1 usage, 2 device/audio failure, 3 device gone or
// invalidated mid-capture (unplugged / default switched). The main app
// respawns onto the Windows default endpoint on any nonzero exit.
// This helper is bundled inside Wicked Clips and only ever run by it.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <functiondiscoverykeys_devpkey.h>
#include <propvarutil.h>
#include <combaseapi.h>

#include <chrono>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <io.h>
#include <string>
#include <vector>

namespace {

constexpr int kSampleRate = 48000;
constexpr int kChannels = 2;
constexpr int kBytesPerFrame = kChannels * 4;  // float32 per channel

template <typename T>
struct ComPtr {
  T* p = nullptr;
  ~ComPtr() { reset(); }
  void reset() {
    if (p) p->Release();
    p = nullptr;
  }
  T** put() {
    reset();
    return &p;
  }
  T* operator->() const { return p; }
  explicit operator bool() const { return p != nullptr; }
};

std::string WideToUtf8(const wchar_t* wide) {
  if (!wide || !*wide) return {};
  const int len = WideCharToMultiByte(CP_UTF8, 0, wide, -1, nullptr, 0, nullptr, nullptr);
  if (len <= 1) return {};
  std::string out(static_cast<size_t>(len - 1), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide, -1, out.data(), len, nullptr, nullptr);
  return out;
}

std::wstring Utf8ToWide(const char* utf8) {
  if (!utf8 || !*utf8) return {};
  const int len = MultiByteToWideChar(CP_UTF8, 0, utf8, -1, nullptr, 0);
  if (len <= 1) return {};
  std::wstring out(static_cast<size_t>(len - 1), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8, -1, out.data(), len);
  return out;
}

std::string JsonEscape(const std::string& in) {
  std::string out;
  out.reserve(in.size() + 8);
  for (unsigned char c : in) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out += static_cast<char>(c);
        }
    }
  }
  return out;
}

int Fail(const char* what, HRESULT hr) {
  // Device-gone gets plain words + its own exit code: the main app shows
  // this line to the user while it switches to the default output.
  if (hr == AUDCLNT_E_DEVICE_INVALIDATED ||
      hr == AUDCLNT_E_RESOURCES_INVALIDATED || hr == E_NOTFOUND) {
    std::fprintf(stderr,
                 "The selected audio device is no longer available "
                 "(unplugged or switched).\n");
    return 3;
  }
  std::fprintf(stderr, "%s failed (HRESULT 0x%08lx)\n", what,
               static_cast<unsigned long>(hr));
  return 2;
}

HRESULT CreateEnumerator(ComPtr<IMMDeviceEnumerator>& enumerator) {
  return CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                          __uuidof(IMMDeviceEnumerator),
                          reinterpret_cast<void**>(enumerator.put()));
}

int ListDevices() {
  ComPtr<IMMDeviceEnumerator> enumerator;
  HRESULT hr = CreateEnumerator(enumerator);
  if (FAILED(hr)) return Fail("MMDeviceEnumerator", hr);

  ComPtr<IMMDevice> defaultDevice;
  std::wstring defaultId;
  if (SUCCEEDED(enumerator->GetDefaultAudioEndpoint(eRender, eConsole,
                                                    defaultDevice.put()))) {
    LPWSTR id = nullptr;
    if (SUCCEEDED(defaultDevice->GetId(&id)) && id) {
      defaultId = id;
      CoTaskMemFree(id);
    }
  }

  ComPtr<IMMDeviceCollection> collection;
  hr = enumerator->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, collection.put());
  if (FAILED(hr)) return Fail("EnumAudioEndpoints", hr);

  UINT count = 0;
  collection->GetCount(&count);
  std::vector<std::string> usedNames;
  std::string json = "{\"devices\":[";
  bool first = true;
  for (UINT i = 0; i < count; ++i) {
    ComPtr<IMMDevice> device;
    if (FAILED(collection->Item(i, device.put()))) continue;
    LPWSTR idWide = nullptr;
    if (FAILED(device->GetId(&idWide)) || !idWide) continue;
    std::wstring id = idWide;
    CoTaskMemFree(idWide);

    std::string name;
    ComPtr<IPropertyStore> store;
    if (SUCCEEDED(device->OpenPropertyStore(STGM_READ, store.put()))) {
      PROPVARIANT value;
      PropVariantInit(&value);
      if (SUCCEEDED(store->GetValue(PKEY_Device_FriendlyName, &value)) &&
          value.vt == VT_LPWSTR && value.pwszVal) {
        name = WideToUtf8(value.pwszVal);
      }
      PropVariantClear(&value);
    }
    if (name.empty()) name = "Playback device";
    // Two identical headsets must stay distinguishable in the picker.
    {
      std::string base = name;
      int suffix = 2;
      auto taken = [&](const std::string& n) {
        for (const auto& u : usedNames) if (u == n) return true;
        return false;
      };
      while (taken(name)) name = base + " (" + std::to_string(suffix++) + ")";
      usedNames.push_back(name);
    }

    if (!first) json += ",";
    first = false;
    json += "{\"id\":\"" + JsonEscape(WideToUtf8(id.c_str())) +
            "\",\"name\":\"" + JsonEscape(name) +
            "\",\"default\":" + (id == defaultId ? "true" : "false") + "}";
  }
  json += "]}\n";
  std::fwrite(json.data(), 1, json.size(), stdout);
  std::fflush(stdout);
  return 0;
}

bool WriteAll(const void* data, size_t bytes) {
  const char* p = static_cast<const char*>(data);
  while (bytes > 0) {
    const size_t written = std::fwrite(p, 1, bytes, stdout);
    if (written == 0) return false;  // pipe closed: parent is gone
    p += written;
    bytes -= written;
  }
  return true;
}

bool WriteSilence(size_t frames) {
  static const char zeros[8192] = {};
  size_t bytes = frames * kBytesPerFrame;
  while (bytes > 0) {
    const size_t chunk = bytes < sizeof(zeros) ? bytes : sizeof(zeros);
    if (!WriteAll(zeros, chunk)) return false;
    bytes -= chunk;
  }
  return true;
}

int Capture(const char* deviceArg) {
  if (deviceArg && std::strlen(deviceArg) > 512) {
    std::fprintf(stderr, "Audio device id is too long.\n");
    return 1;
  }
  if (deviceArg) {
    for (const unsigned char* c =
             reinterpret_cast<const unsigned char*>(deviceArg); *c; ++c) {
      if (*c < 0x20 || *c == 0x7f) {
        std::fprintf(stderr, "Audio device id contains invalid characters.\n");
        return 1;
      }
    }
  }
  ComPtr<IMMDeviceEnumerator> enumerator;
  HRESULT hr = CreateEnumerator(enumerator);
  if (FAILED(hr)) return Fail("MMDeviceEnumerator", hr);

  ComPtr<IMMDevice> device;
  if (!deviceArg || std::strcmp(deviceArg, "default") == 0 || !*deviceArg) {
    hr = enumerator->GetDefaultAudioEndpoint(eRender, eConsole, device.put());
  } else {
    const std::wstring id = Utf8ToWide(deviceArg);
    hr = enumerator->GetDevice(id.c_str(), device.put());
  }
  if (FAILED(hr)) return Fail("GetDevice", hr);

  ComPtr<IAudioClient> client;
  hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                        reinterpret_cast<void**>(client.put()));
  if (FAILED(hr)) return Fail("IAudioClient Activate", hr);

  // Ask WASAPI shared mode to convert whatever the endpoint mix format is
  // into the exact format FFmpeg is told to expect on pipe:3.
  WAVEFORMATEX format = {};
  format.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
  format.nChannels = kChannels;
  format.nSamplesPerSec = kSampleRate;
  format.wBitsPerSample = 32;
  format.nBlockAlign = static_cast<WORD>(kBytesPerFrame);
  format.nAvgBytesPerSec = kSampleRate * kBytesPerFrame;
  format.cbSize = 0;

  const DWORD flags = AUDCLNT_STREAMFLAGS_LOOPBACK |
                      AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                      AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                      AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
  // 200 ms shared buffer (REFERENCE_TIME units are 100 ns).
  hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 2000000, 0, &format, nullptr);
  if (FAILED(hr)) return Fail("IAudioClient Initialize", hr);

  HANDLE event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (!event) return Fail("CreateEvent", HRESULT_FROM_WIN32(GetLastError()));
  hr = client->SetEventHandle(event);
  if (FAILED(hr)) {
    CloseHandle(event);
    return Fail("SetEventHandle", hr);
  }

  ComPtr<IAudioCaptureClient> capture;
  hr = client->GetService(__uuidof(IAudioCaptureClient),
                          reinterpret_cast<void**>(capture.put()));
  if (FAILED(hr)) {
    CloseHandle(event);
    return Fail("IAudioCaptureClient", hr);
  }

  _setmode(_fileno(stdout), _O_BINARY);
  hr = client->Start();
  if (FAILED(hr)) {
    CloseHandle(event);
    return Fail("IAudioClient Start", hr);
  }

  // Loopback endpoints deliver no packets while nothing is playing on some
  // drivers. Pace output against a steady clock and fill gaps with silence
  // so the audio stream stays continuous and in sync with the video.
  const auto started = std::chrono::steady_clock::now();
  long long framesWritten = 0;
  int result = 0;
  bool running = true;
  while (running) {
    WaitForSingleObject(event, 50);
    for (;;) {
      UINT32 packetFrames = 0;
      hr = capture->GetNextPacketSize(&packetFrames);
      if (FAILED(hr)) {
        result = Fail("GetNextPacketSize", hr);
        running = false;
        break;
      }
      if (packetFrames == 0) break;
      BYTE* data = nullptr;
      UINT32 frames = 0;
      DWORD bufferFlags = 0;
      hr = capture->GetBuffer(&data, &frames, &bufferFlags, nullptr, nullptr);
      if (FAILED(hr)) {
        result = Fail("GetBuffer", hr);
        running = false;
        break;
      }
      bool ok = true;
      if (bufferFlags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) {
        // Driver dropped samples (device switch / reset): keep going, the
        // silence pacer below re-aligns output to the steady clock.
        std::fprintf(stderr, "Audio stream discontinuity; continuing.\n");
      }
      // Clock-drift guard: never run more than 500 ms ahead of real time,
      // or an initial burst would push game audio out of sync for good.
      const double elapsedNow =
          std::chrono::duration<double>(std::chrono::steady_clock::now() - started)
              .count();
      if (frames > 0 &&
          framesWritten > static_cast<long long>(elapsedNow * kSampleRate) +
                              kSampleRate / 2) {
        capture->ReleaseBuffer(frames);
        continue;
      }
      if (frames > 0) {
        if (bufferFlags & AUDCLNT_BUFFERFLAGS_SILENT) {
          ok = WriteSilence(frames);
        } else {
          ok = WriteAll(data, static_cast<size_t>(frames) * kBytesPerFrame);
        }
        framesWritten += frames;
      }
      capture->ReleaseBuffer(frames);
      if (!ok) {  // parent closed the pipe: clean shutdown
        running = false;
        result = 0;
        break;
      }
    }
    if (!running) break;
    const double elapsed =
        std::chrono::duration<double>(std::chrono::steady_clock::now() - started)
            .count();
    const long long expected =
        static_cast<long long>(elapsed * kSampleRate) - kSampleRate / 20;  // 50 ms slack
    if (expected > framesWritten) {
      long long gap = expected - framesWritten;
      if (gap > kSampleRate) gap = kSampleRate;  // never burst more than 1 s
      if (!WriteSilence(static_cast<size_t>(gap))) break;
      framesWritten += gap;
    }
    std::fflush(stdout);
  }

  client->Stop();
  CloseHandle(event);
  return result;
}

}  // namespace

int main(int argc, char** argv) {
  const HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (FAILED(hr)) return Fail("CoInitializeEx", hr);
  int result = 1;
  if (argc == 2 && std::strcmp(argv[1], "devices") == 0) {
    result = ListDevices();
  } else if ((argc == 2 || argc == 3) && std::strcmp(argv[1], "capture") == 0) {
    result = Capture(argc == 3 ? argv[2] : "default");
  } else {
    std::fprintf(stderr, "Usage: WickedAudio.exe devices | capture <endpoint-id|default>\n");
  }
  CoUninitialize();
  return result;
}
