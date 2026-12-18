// Adapted from MeltyCat's animation.cpp and animation.h (viztopia, MIT).
// See public/third-party/meltycat-license.txt.
export const PET_WIDTH = 224;
export const PET_HEIGHT = 190;
export const FACE = { x: 56, y: 53 };
const clamp = (value) => Math.max(0, Math.min(1, value));
const smooth = (value) => value * value * (3 - 2 * value);
const approach = (value, target, step) => value + Math.max(-step, Math.min(step, target - value));
export class MeltycatMotion {
    previousFrame;
    lastActivity;
    animationTime = 0;
    pointer = FACE;
    cursor = FACE;
    lastPointer = -Infinity;
    lastFastMotion = -Infinity;
    fastTime = 0;
    fastTravel = 0;
    fastDelta = { x: 0, y: 0 };
    huntUntil = 0;
    lastStroke = -Infinity;
    strokeStart = 0;
    heartStart = -Infinity;
    alert = 1;
    hunt = 0;
    squint = 0;
    random;
    nextBlink;
    nextCurl;
    constructor(now, random = Math.random) {
        this.random = random;
        this.previousFrame = this.lastActivity = now;
        this.nextBlink = this.blinkInterval();
        this.nextCurl = this.curlInterval();
    }
    activity(now) {
        this.lastActivity = now;
    }
    leave() {
        this.pointer = FACE;
        this.lastPointer = this.lastStroke = -Infinity;
    }
    observePointer(now, point) {
        const dx = point.x - this.pointer.x;
        const dy = point.y - this.pointer.y;
        const distance = Math.hypot(dx, dy);
        const elapsed = (now - this.lastPointer) / 1000;
        this.pointer = point;
        this.lastPointer = now;
        if (!distance)
            return;
        this.activity(now);
        if (elapsed <= 0 || elapsed > 0.15)
            return;
        const speed = distance / elapsed;
        const overHead = Math.hypot((point.x - FACE.x) / 34, (point.y - FACE.y) / 39) <= 1;
        if (overHead && distance >= 2.5 && speed <= 460) {
            if (now - this.lastStroke > 400)
                this.strokeStart = now;
            this.lastStroke = now;
            if (now - this.strokeStart >= 3000 && now - this.heartStart >= 4250)
                this.heartStart = now;
        }
        if (speed < 1450)
            return;
        if (now - this.lastFastMotion > 240) {
            this.fastTime = this.fastTravel = 0;
            this.fastDelta = { x: 0, y: 0 };
        }
        this.lastFastMotion = now;
        this.fastTime += elapsed;
        this.fastTravel += distance;
        this.fastDelta.x += dx;
        this.fastDelta.y += dy;
        if (this.fastTime >= 0.115 && this.fastTravel >= 1.5 * Math.hypot(this.fastDelta.x, this.fastDelta.y)) {
            this.huntUntil = now + 1250;
        }
    }
    sample(now, running, celebrationEnds, reduced) {
        const dt = Math.max(0, Math.min(0.05, (now - this.previousFrame) / 1000));
        this.previousFrame = now;
        const celebrating = now < celebrationEnds;
        const sleepAge = Math.max(0, (now - this.lastActivity - 6000) / 1000);
        const awake = running || celebrating || sleepAge === 0;
        const hunting = now < this.huntUntil;
        const petted = now - this.lastStroke <= 400 && this.lastStroke - this.strokeStart >= 3000;
        const follow = 1 - Math.exp(-19 * dt);
        this.cursor = reduced ? this.pointer : {
            x: this.cursor.x + (this.pointer.x - this.cursor.x) * follow,
            y: this.cursor.y + (this.pointer.y - this.cursor.y) * follow,
        };
        this.alert = reduced ? Number(awake) : approach(this.alert, Number(awake), dt / (awake ? 0.24 : 0.48));
        this.hunt = reduced ? 0 : approach(this.hunt, Number(hunting), dt / (hunting ? 0.18 : 0.55));
        this.squint = reduced ? 0 : approach(this.squint, Number(petted), dt / (petted ? 0.28 : 1));
        const tailMotion = awake ? 1 : 1 - smooth(clamp((sleepAge - 5) / 7.5));
        if (tailMotion > 0 && !reduced)
            this.animationTime += dt;
        const time = this.animationTime;
        if (time > this.nextBlink + 0.16)
            this.nextBlink = time + this.blinkInterval();
        if (time > this.nextCurl + 2.2)
            this.nextCurl = time + this.curlInterval();
        const hunt = smooth(this.hunt);
        const squint = smooth(this.squint);
        const blink = Math.sin(Math.PI * clamp((time - this.nextBlink) / 0.16)) * (1 - hunt) * (1 - squint);
        const curl = Math.sin(Math.PI * clamp((time - this.nextCurl) / 2.2));
        const swing = 0.53 * Math.sin(1.84 * time) + 0.23 * Math.sin(2.73 * time + 0.6);
        const brace = hunt * 0.65;
        const cheer = celebrating && !reduced ? Math.sin(Math.PI * clamp((celebrationEnds - now) / 2000)) : 0;
        return {
            gaze: this.cursor,
            alert: this.alert,
            eyeOpen: celebrating ? 0 : this.alert * (1 - blink) * (1 - 0.93 * squint),
            squint, hunt, brace,
            headLift: celebrating ? 8 * cheer : 16 * brace,
            swing: reduced ? 0 : swing * tailMotion,
            curl: reduced ? 0 : curl * curl * tailMotion * this.alert,
            tailMotion,
            tailTwitch: 0.62 * brace * Math.sin(39 * time),
            breath: awake || reduced ? 0 : Math.sin(sleepAge * 2.1) * 0.7,
            dreamAge: awake || sleepAge < 5 || reduced ? -1 : (sleepAge - 5) % 6.5,
            heartAge: reduced ? Infinity : (now - this.heartStart) / 1000,
            celebrating,
        };
    }
    blinkInterval() { return 3 + this.random() * 4; }
    curlInterval() { return 10.5 + this.random() * 10.5; }
}
