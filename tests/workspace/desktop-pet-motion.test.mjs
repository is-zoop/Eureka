import assert from "node:assert/strict";
import test from "node:test";
import { MeltycatMotion } from "../../desktop/ui/meltycat-motion.js";

function advance(motion, start, end, running = false) {
  for (let time = start; time < end; time += 20) motion.sample(time, running, 0, false);
  return motion.sample(end, running, 0, false);
}

test("the cat swishes its tail and blinks with no task or pointer input", () => {
  const motion = new MeltycatMotion(0, () => 0);
  const awake = motion.sample(0, false, 0, false);
  const midSwish = advance(motion, 20, 700);
  const blink = advance(motion, 720, 3080);
  const reopened = advance(motion, 3100, 3200);
  assert.equal(awake.eyeOpen, 1);
  assert.ok(Math.abs(awake.swing - midSwish.swing) > 0.2);
  assert.ok(blink.eyeOpen < 0.05);
  assert.equal(reopened.eyeOpen, 1);
});

test("the cat sleeps after idle time and wakes to follow the pointer", () => {
  const motion = new MeltycatMotion(0, () => 0);
  const asleep = advance(motion, 0, 6700);
  assert.equal(asleep.alert, 0);
  assert.equal(asleep.eyeOpen, 0);

  motion.observePointer(6720, { x: 10, y: 90 });
  const left = advance(motion, 6720, 7100);
  motion.observePointer(7120, { x: 160, y: 90 });
  const right = advance(motion, 7120, 7500);
  assert.equal(left.alert, 1);
  assert.ok(left.gaze.x < 15);
  assert.ok(right.gaze.x > 155);
});

test("shaking the pointer triggers the hunt pose and releasing it eases back", () => {
  const motion = new MeltycatMotion(0, () => 0);
  for (let time = 20; time <= 240; time += 20) {
    motion.observePointer(time, { x: time % 40 === 0 ? 400 : 220, y: 70 });
    motion.sample(time, false, 0, false);
  }
  const hunt = advance(motion, 260, 500);
  assert.equal(hunt.hunt, 1);
  assert.ok(hunt.headLift > 8);
  assert.equal(advance(motion, 520, 2100).hunt, 0);
});

test("slow strokes over the head make the cat squint and show hearts", () => {
  const motion = new MeltycatMotion(0, () => 0);
  for (let time = 60; time <= 3300; time += 60) {
    motion.observePointer(time, { x: time % 120 === 0 ? 60 : 52, y: 50 });
    motion.sample(time, false, 0, false);
  }
  const pose = motion.sample(3320, false, 0, false);
  assert.ok(pose.squint > 0.75);
  assert.ok(pose.heartAge > 0 && pose.heartAge < 0.3);
});
