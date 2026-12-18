#include "music.h"

#include "../third_party/btt/BTT.h"

#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <audiopolicy.h>
#include <endpointvolume.h>
#include <mmdeviceapi.h>
#include <wrl.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <cwchar>
#include <memory>
#include <stdexcept>
#include <utility>

namespace music {
namespace {

using namespace std::chrono_literals;
using Microsoft::WRL::ComPtr;

constexpr int captureRate = 44100;
constexpr int analysisRate = captureRate / 2;
constexpr double captureFrameMs = 1000.0 / captureRate;
constexpr auto hold = 5s;
constexpr auto quietGap = 600ms;

void Check(HRESULT result) {
    if (FAILED(result)) throw std::runtime_error("process audio capture failed");
}

class Handle {
public:
    explicit Handle(HANDLE value) : value_(value) {}
    ~Handle() { if (value_) CloseHandle(value_); }
    Handle(const Handle&) = delete;
    HANDLE Get() const { return value_; }
private:
    HANDLE value_;
};

class Com {
public:
    Com() { Check(CoInitializeEx(nullptr, COINIT_MULTITHREADED)); }
    ~Com() { CoUninitialize(); }
};

class Activation final : public Microsoft::WRL::RuntimeClass<
    Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>,
    Microsoft::WRL::FtmBase, IActivateAudioInterfaceCompletionHandler> {
public:
    STDMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation* operation) override {
        ComPtr<IUnknown> result;
        HRESULT activated = E_FAIL;
        status = operation->GetActivateResult(&activated, &result);
        if (SUCCEEDED(status)) status = activated;
        if (SUCCEEDED(status)) status = result.As(&client);
        SetEvent(ready.Get());
        return S_OK;
    }

    const Handle ready{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    HRESULT status = E_FAIL;
    ComPtr<IAudioClient> client;
};

bool SpotifyProcess(DWORD pid) {
    const Handle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
    wchar_t image[MAX_PATH]{};
    DWORD length = ARRAYSIZE(image);
    if (!process.Get() || !QueryFullProcessImageNameW(process.Get(), 0, image, &length)) return false;
    const auto* separator = std::wcsrchr(image, L'\\');
    return separator && _wcsicmp(separator + 1, L"Spotify.exe") == 0;
}

DWORD AudibleSpotify() {
    ComPtr<IMMDeviceEnumerator> endpoints;
    Check(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&endpoints)));
    ComPtr<IMMDeviceCollection> devices;
    Check(endpoints->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &devices));
    UINT count = 0;
    Check(devices->GetCount(&count));
    float best = .004f;
    DWORD selected = 0;
    for (UINT i = 0; i < count; ++i) {
        ComPtr<IMMDevice> device;
        ComPtr<IAudioSessionManager2> manager;
        ComPtr<IAudioSessionEnumerator> sessions;
        int size = 0;
        if (FAILED(devices->Item(i, &device)) ||
            FAILED(device->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr,
                                    reinterpret_cast<void**>(manager.GetAddressOf()))) ||
            FAILED(manager->GetSessionEnumerator(&sessions)) || FAILED(sessions->GetCount(&size))) continue;
        for (int j = 0; j < size; ++j) {
            ComPtr<IAudioSessionControl> session;
            ComPtr<IAudioSessionControl2> process;
            ComPtr<IAudioMeterInformation> meter;
            AudioSessionState state{};
            DWORD pid = 0;
            float peak = 0;
            if (FAILED(sessions->GetSession(j, &session)) ||
                FAILED(session->GetState(&state)) || state != AudioSessionStateActive ||
                FAILED(session.As(&meter)) || FAILED(meter->GetPeakValue(&peak)) || peak <= best ||
                FAILED(session.As(&process)) || FAILED(process->GetProcessId(&pid)) || !SpotifyProcess(pid)) continue;
            best = peak;
            selected = pid;
        }
    }
    return selected;
}

ComPtr<IAudioClient> Activate(DWORD pid, HANDLE stop) {
    AUDIOCLIENT_ACTIVATION_PARAMS params{};
    params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    params.ProcessLoopbackParams.TargetProcessId = pid;
    params.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
    PROPVARIANT properties{};
    properties.vt = VT_BLOB;
    properties.blob.cbSize = sizeof(params);
    properties.blob.pBlobData = reinterpret_cast<BYTE*>(&params);
    const auto handler = Microsoft::WRL::Make<Activation>();
    if (!handler || !handler->ready.Get()) throw std::bad_alloc();
    ComPtr<IActivateAudioInterfaceAsyncOperation> pending;
    Check(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient),
                                      &properties, handler.Get(), &pending));
    const HANDLE events[] = {stop, handler->ready.Get()};
    const DWORD result = WaitForMultipleObjects(ARRAYSIZE(events), events, FALSE, 5000);
    if (result == WAIT_OBJECT_0) return {};
    if (result != WAIT_OBJECT_0 + 1) throw std::runtime_error("capture activation timed out");
    Check(handler->status);
    return handler->client;
}

class RunningAudio {
public:
    explicit RunningAudio(IAudioClient& client) : client_(client) { Check(client_.Start()); }
    ~RunningAudio() { client_.Stop(); }
private:
    IAudioClient& client_;
};

Clock::duration Milliseconds(double value) {
    return std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double, std::milli>(value));
}

Clock::time_point AudioTime(UINT64 timestamp, Clock::time_point now) {
    LARGE_INTEGER counter{}, frequency{};
    QueryPerformanceCounter(&counter);
    QueryPerformanceFrequency(&frequency);
    const double age = 1000.0 * counter.QuadPart / frequency.QuadPart - timestamp / 10000.0;
    return now - Milliseconds(std::clamp(age, -1000., 1000.));
}

Clock::duration OutputLatency() {
    ComPtr<IMMDeviceEnumerator> devices;
    ComPtr<IMMDevice> endpoint;
    ComPtr<IAudioClient> render;
    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&devices))) ||
        FAILED(devices->GetDefaultAudioEndpoint(eRender, eConsole, &endpoint)) ||
        FAILED(endpoint->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                                  reinterpret_cast<void**>(render.GetAddressOf())))) return {};

    WAVEFORMATEX* format = nullptr;
    if (FAILED(render->GetMixFormat(&format))) return {};
    const std::unique_ptr<WAVEFORMATEX, decltype(&CoTaskMemFree)> mix(format, CoTaskMemFree);
    REFERENCE_TIME latency = 0, period = 0;
    // Query the real output path without starting a rendering stream.
    if (FAILED(render->Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 0, 0, mix.get(), nullptr)) ||
        FAILED(render->GetStreamLatency(&latency)) ||
        FAILED(render->GetDevicePeriod(&period, nullptr))) return {};
    return Milliseconds((static_cast<double>(latency) + static_cast<double>(period)) / 10000.0);
}

class HalfRateMono {
public:
    void Reset() { next_ = 0; }

    template<class Emit>
    void Consume(const short* pcm, UINT32 frames, Emit emit) {
        // The Mac linear resampler lands on integer sample indices at 2:1.
        for (UINT32 i = next_; i < frames; i += 2)
            emit(Mono(pcm, i), i);
        next_ = (next_ + frames) % 2;
    }

    static float Mono(const short* pcm, UINT32 i) {
        return pcm ? (pcm[2 * i] + pcm[2 * i + 1]) / 65536.0f : 0.0f;
    }

private:
    UINT32 next_ = 0;
};

class Tracker {
public:
    explicit Tracker(Clock::duration outputLatency = {}) : outputLatency_(outputLatency) {}

    std::vector<Clock::time_point> TakeBeats() { return std::exchange(beats_, {}); }
    bool HasBeats() const { return !beats_.empty(); }

    void Gap() {
        tracker_.reset();
        resampler_.Reset();
        beat_.reset();
        count_ = 0;
        processed_ = 0;
    }

    void Consume(const short* pcm, UINT32 frames, Clock::time_point at, Snapshot& state) {
        float energy = 0;
        if (pcm) {
            for (UINT32 i = 0; i < frames; ++i) {
                const float value = HalfRateMono::Mono(pcm, i);
                energy += value * value;
            }
        }
        if (frames && energy / static_cast<float>(frames) > .001f * .001f) {
            state.heardAt = at + outputLatency_;
            state.status = CaptureStatus::Ready;
        }
        if (!tracker_) {
            tracker_.reset(btt_new(512, 4, 15, 512, 512, 512, analysisRate, 429, 1098));
            if (!tracker_) throw std::bad_alloc();
            btt_set_gaussian_tempo_histogram_width(tracker_.get(), 2.5);
            btt_set_gaussian_tempo_histogram_decay(tracker_.get(), 0.999 * 0.999);
            btt_set_beat_prediction_adjustment(tracker_.get(), 5);
            btt_set_predicted_beat_trigger_index(tracker_.get(), 10);
            btt_set_predicted_beat_gaussian_width(tracker_.get(), 5);
            btt_set_beat_tracking_callback(tracker_.get(), OnBeat, this);
        }
        resampler_.Consume(pcm, frames, [this, at](float sample, UINT32 offset) {
            if (!count_) blockTime_ = at + Milliseconds(offset * captureFrameMs);
            block_[count_++] = sample;
            if (count_ != block_.size()) return;
            btt_process(tracker_.get(), block_.data(), static_cast<int>(block_.size()));
            processed_ += block_.size();
            count_ = 0;
        });
        state.beatAt = beat_;
        state.tempo = btt_get_tempo_bpm(tracker_.get());
        state.certainty = btt_get_tempo_certainty(tracker_.get());
    }

private:
    struct Destroy { void operator()(BTT* value) const { btt_destroy(value); } };
    static void OnBeat(void* context, unsigned long long sample) { static_cast<Tracker*>(context)->Beat(sample); }

    void Beat(unsigned long long sample) {
        const double relative = static_cast<double>(sample) - static_cast<double>(processed_);
        if (std::abs(relative) > analysisRate) return;
        // BTT counts half-rate samples, while the block origin is on the capture clock.
        beat_ = blockTime_ + Milliseconds(relative * 1000.0 / analysisRate) + outputLatency_;
        beats_.push_back(*beat_);
    }

    std::unique_ptr<BTT, Destroy> tracker_;
    HalfRateMono resampler_;
    std::array<dft_sample_t, 64> block_{};
    std::size_t count_ = 0;
    unsigned long long processed_ = 0;
    Clock::time_point blockTime_{};
    Clock::duration outputLatency_;
    std::optional<Clock::time_point> beat_;
    std::vector<Clock::time_point> beats_;
};

template<class Publish>
void ReadPackets(IAudioClient& client, HANDLE stop, HANDLE target, DWORD pid, Snapshot& state, Publish publish) {
    WAVEFORMATEX format{};
    format.wFormatTag = WAVE_FORMAT_PCM;
    format.nChannels = 2;
    format.nSamplesPerSec = captureRate;
    format.wBitsPerSample = 16;
    format.nBlockAlign = 4;
    format.nAvgBytesPerSec = captureRate * format.nBlockAlign;
    const Handle ready(CreateEventW(nullptr, FALSE, FALSE, nullptr));
    if (!ready.Get()) throw std::runtime_error("capture event unavailable");
    Check(client.Initialize(AUDCLNT_SHAREMODE_SHARED,
                            AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, 0, 0, &format, nullptr));
    Check(client.SetEventHandle(ready.Get()));
    ComPtr<IAudioCaptureClient> packets;
    Check(client.GetService(IID_PPV_ARGS(&packets)));
    RunningAudio running(client);
    Tracker tracker(OutputLatency());
    const HANDLE events[] = {stop, target, ready.Get()};
    const auto started = Clock::now();
    auto nextPublish = started;
    auto nextCheck = nextPublish + 2s;
    for (;;) {
        const DWORD result = WaitForMultipleObjects(ARRAYSIZE(events), events, FALSE, 500);
        if (result == WAIT_OBJECT_0 || result == WAIT_OBJECT_0 + 1) break;
        const auto checkAt = Clock::now();
        if (checkAt >= nextCheck) {
            nextCheck = checkAt + 2s;
            if (!state.heardAt || checkAt - *state.heardAt > 2s) {
                const auto audible = AudibleSpotify();
                if (audible && audible != pid) break;
                if (audible) throw std::runtime_error("Spotify has output but capture is inaudible");
                if (checkAt - std::max(started, state.heardAt.value_or(started)) >= hold) break;
            }
        }
        if (result == WAIT_TIMEOUT) continue;
        if (result != WAIT_OBJECT_0 + 2) throw std::runtime_error("capture wait failed");
        for (;;) {
            UINT32 size = 0;
            Check(packets->GetNextPacketSize(&size));
            if (!size) break;
            BYTE* bytes = nullptr;
            UINT32 frames = 0;
            DWORD flags = 0;
            UINT64 timestamp = 0;
            Check(packets->GetBuffer(&bytes, &frames, &flags, nullptr, &timestamp));
            const auto now = Clock::now();
            try {
                if (flags & (AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY | AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR))
                    tracker.Gap();
                if (!(flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR)) {
                    const auto* pcm = flags & AUDCLNT_BUFFERFLAGS_SILENT ? nullptr : reinterpret_cast<const short*>(bytes);
                    tracker.Consume(pcm, frames, AudioTime(timestamp, now), state);
                } else {
                    state.beatAt.reset();
                    state.tempo = state.certainty = 0;
                }
            } catch (...) {
                packets->ReleaseBuffer(frames);
                throw;
            }
            Check(packets->ReleaseBuffer(frames));
            if (now >= nextPublish || tracker.HasBeats()) {
                publish(state, tracker.TakeBeats());
                nextPublish = now + 25ms;
            }
        }
    }
    publish(state, tracker.TakeBeats());
}

} // namespace

bool Supported() {
    static const bool supported = [] {
        const FARPROC address = GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion");
        using QueryVersion = LONG (WINAPI*)(OSVERSIONINFOW*);
        QueryVersion query = nullptr;
        static_assert(sizeof(query) == sizeof(address));
        std::memcpy(&query, &address, sizeof(query));
        OSVERSIONINFOW version{};
        version.dwOSVersionInfoSize = sizeof(version);
        return query && query(&version) == 0 && SupportsBuild(version.dwBuildNumber);
    }();
    return supported;
}

bool Snapshot::Present(Clock::time_point now) const {
    return status == CaptureStatus::Ready && heardAt && now - *heardAt < hold;
}

GrooveMode MusicMood::Update(Clock::time_point now, const Snapshot& sound) {
    const bool audible = sound.Present(now) && now - *sound.heardAt <= quietGap;
    if (!audible || !std::isfinite(sound.tempo) || sound.tempo <= 0) {
        steady_ = false;
        anchor_.reset();
        recent_.clear();
        return audible ? GrooveMode::Sway : GrooveMode::Off;
    }
    Hold(sound.tempo, now);
    const auto current = std::find_if(recent_.begin(), recent_.end(), [now](const Sample& sample) {
        return now - sample.at < 4s;
    });
    recent_.erase(recent_.begin(), current);
    recent_.push_back({now, sound.certainty});
    sorted_.clear();
    for (const auto& sample : recent_) sorted_.push_back(sample.certainty);
    std::sort(sorted_.begin(), sorted_.end());
    const auto middle = sorted_.size() / 2;
    const double median = sorted_.size() % 2 ? sorted_[middle] : (sorted_[middle - 1] + sorted_[middle]) / 2;
    const bool held = now - holdStart_ >= 4s;
    const bool recentBeat = sound.beatAt && now - *sound.beatAt <= 2s;
    steady_ = recentBeat && (sound.certainty >= (steady_ ? 0.4 : 0.5) ||
                            (held && median >= (steady_ ? 0.2 : 0.3)));
    return steady_ ? GrooveMode::Nod : GrooveMode::Sway;
}

void MusicMood::Hold(double tempo, Clock::time_point now) {
    if (!anchor_) {
        anchor_ = tempo;
        holdStart_ = now;
        offSince_.reset();
        return;
    }
    double ratio = tempo / *anchor_;
    while (ratio >= 1.5) ratio /= 2;
    while (ratio < 0.75) ratio *= 2;
    if (std::abs(std::log2(ratio)) < 0.04) {
        offSince_.reset();
        return;
    }
    if (!offSince_) offSince_ = now;
    if (now - *offSince_ >= 2s) {
        anchor_ = tempo;
        holdStart_ = now;
        offSince_.reset();
    }
}

Capture::~Capture() { SetEnabled(false); }

void Capture::SetEnabled(bool enabled) {
    enabled = enabled && Supported();
    if (enabled_ == enabled) return;
    enabled_ = enabled;
    if (!enabled) {
        if (stop_) SetEvent(stop_);
        if (worker_.joinable()) worker_.join();
        if (stop_) CloseHandle(stop_);
        stop_ = nullptr;
        const std::lock_guard<std::mutex> guard(lock_);
        state_ = {};
        beats_.clear();
        return;
    }
    stop_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (stop_) {
        try {
            worker_ = std::thread(&Capture::Run, this);
            return;
        } catch (const std::exception&) {
            CloseHandle(stop_);
            stop_ = nullptr;
        }
    }
    Publish({{}, {}, CaptureStatus::Unavailable});
}

Snapshot Capture::Read() {
    if (!enabled_) return {};
    const std::lock_guard<std::mutex> guard(lock_);
    return state_;
}

Snapshot Capture::Take(std::vector<Clock::time_point>& beats) {
    beats.clear();
    if (!enabled_) return {};
    const std::lock_guard<std::mutex> guard(lock_);
    beats.swap(beats_);
    return state_;
}

void Capture::Publish(Snapshot state, const std::vector<Clock::time_point>& beats) {
    const std::lock_guard<std::mutex> guard(lock_);
    state_ = state;
    if (state.status != CaptureStatus::Ready) beats_.clear();
    else beats_.insert(beats_.end(), beats.begin(), beats.end());
}

void Capture::Run() {
    try {
        const Com com;
        Snapshot state;
        while (WaitForSingleObject(stop_, 0) == WAIT_TIMEOUT) {
            DWORD pid = 0;
            try {
                pid = AudibleSpotify();
                if (pid) {
                    const Handle target(OpenProcess(SYNCHRONIZE, FALSE, pid));
                    if (!target.Get()) throw std::runtime_error("Spotify process unavailable");
                    if (WaitForSingleObject(target.Get(), 0) == WAIT_TIMEOUT) {
                        auto client = Activate(pid, stop_);
                        if (client) {
                            ReadPackets(*client.Get(), stop_, target.Get(), pid, state,
                                        [this](Snapshot value, const std::vector<Clock::time_point>& beats) {
                                            Publish(value, beats);
                                        });
                            state.beatAt.reset();
                            state.tempo = state.certainty = 0;
                            Publish(state);
                        }
                    }
                } else if (state.status == CaptureStatus::SpotifyInaudible) {
                    state.status = CaptureStatus::Ready;
                    Publish(state);
                }
            } catch (const std::exception&) {
                state = {{}, {}, pid ? CaptureStatus::SpotifyInaudible : CaptureStatus::Unavailable};
                Publish(state);
            }
            const DWORD retryMs = state.status == CaptureStatus::Ready ? 1000 : 2000;
            if (WaitForSingleObject(stop_, retryMs) != WAIT_TIMEOUT) break;
        }
    } catch (const std::exception&) {
        Publish({{}, {}, CaptureStatus::Unavailable});
    }
}

} // namespace music
