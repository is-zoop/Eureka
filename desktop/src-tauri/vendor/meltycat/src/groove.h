#pragma once

#include <algorithm>
#include <chrono>
#include <cmath>
#include <optional>
#include <vector>

namespace music {

using Clock = std::chrono::steady_clock;

enum class GrooveMode { Off, Sway, Nod };
struct Motion { double nod = 0, tilt = 0; };

// The motion vocabulary in macos/Sources/Groove.swift.
class Groove {
public:
    void Add(const std::vector<Clock::time_point>& beats) {
        if (beats.empty()) return;
        pending_.insert(pending_.end(), beats.begin(), beats.end());
        std::sort(pending_.begin(), pending_.end());
    }

    double Amount() const { return amount_; }

    Motion Update(Clock::time_point now, GrooveMode mode) {
        const double dt = std::clamp(Seconds(now - lastNow_.value_or(now)), 0.0, 0.1);
        lastNow_ = now;
        const auto due = std::upper_bound(pending_.begin(), pending_.end(), now);
        for (auto beat = pending_.begin(); beat != due; ++beat) {
            if (lastBeat_) period_ = std::clamp(Seconds(*beat - *lastBeat_), 0.25, 1.5);
            lastBeat_ = *beat;
            ++count_;
        }
        pending_.erase(pending_.begin(), due);
        amount_ = Step(amount_, mode == GrooveMode::Off ? 0 : 1, dt / (mode == GrooveMode::Off ? 0.6 : 0.8));
        nodBlend_ = Step(nodBlend_, mode == GrooveMode::Nod ? 1 : 0, dt / 0.5);
        if (amount_ <= 0) return {};

        constexpr double pi = 3.14159265358979323846;
        constexpr double swayPeriod = 2.6;
        constexpr double attack = 0.05;
        const double sway = std::sin(2 * pi * Seconds(now.time_since_epoch()) / swayPeriod);
        double dip = 0, lean = 0;
        if (lastBeat_) {
            const double age = Seconds(now - *lastBeat_);
            const double fall = 0.45 * period_ - attack;
            const double raw = age < attack ? age / attack : std::max(0.0, 1 - (age - attack) / fall);
            const double u = std::clamp(raw, 0.0, 1.0);
            dip = u * u * (3 - 2 * u);
            lean = (count_ % 2 == 0 ? 1 : -1) * std::cos(pi * std::min(age / period_, 1.0));
        }
        return {amount_ * nodBlend_ * dip, amount_ * ((1 - nodBlend_) * sway + nodBlend_ * 0.6 * lean)};
    }

private:
    static double Seconds(Clock::duration duration) { return std::chrono::duration<double>(duration).count(); }
    static double Step(double value, double target, double by) { return value + std::clamp(target - value, -by, by); }

    double amount_ = 0;
    double nodBlend_ = 0;
    std::vector<Clock::time_point> pending_;
    std::optional<Clock::time_point> lastBeat_;
    double period_ = 0.5;
    std::size_t count_ = 0;
    std::optional<Clock::time_point> lastNow_;
};

} // namespace music
