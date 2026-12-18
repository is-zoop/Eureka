// C boundary for the bundled MeltyCat Spotify process-loopback capture.
#include "music.h"
#include <memory>

namespace {
struct Player {
    music::Capture capture;
    music::MusicMood mood;
    music::Groove groove;
    std::vector<music::Clock::time_point> beats;
};
}

extern "C" int eureka_pet_music_supported() noexcept {
    return music::Supported() ? 1 : 0;
}

extern "C" void* eureka_pet_music_create() noexcept {
    try {
        auto player = std::make_unique<Player>();
        player->capture.SetEnabled(true);
        return player.release();
    } catch (...) { return nullptr; }
}

extern "C" void eureka_pet_music_stop(void* value) noexcept {
    delete static_cast<Player*>(value);
}

extern "C" int eureka_pet_music_read(void* value, double* nod, double* tilt) noexcept {
    try {
        auto& player = *static_cast<Player*>(value);
        const auto now = music::Clock::now();
        const auto sound = player.capture.Take(player.beats);
        player.groove.Add(player.beats);
        const auto motion = player.groove.Update(now, player.mood.Update(now, sound));
        *nod = motion.nod;
        *tilt = motion.tilt;
        return sound.Present(now) ? 1 : 0;
    } catch (...) { return 0; }
}
