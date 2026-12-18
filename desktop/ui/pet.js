import { MeltycatMotion, PET_HEIGHT, PET_WIDTH } from "./meltycat-motion.js";
import { createMeltycatPainter } from "./paint-meltycat.js";
import { PetEffects } from "./meltycat-effects.js";
import { petSkins } from "./pet-skins.js";

const { core, event } = window.__TAURI__;
const target = { kind: "Webview", label: "eureka-titlebar" };
const canvas = document.createElement("canvas");
const context = canvas.getContext("2d", { willReadFrequently: true });
let paint;
const effects = new PetEffects();
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
const motion = new MeltycatMotion(performance.now());

let layout;
let bytes;
let running = false;
let celebrationEnds = 0;
let inputTick;
let frame;
let lastPaint = -Infinity;
let sending = false;
let failed = false;
let music = null;

async function sendFrame(now) {
  sending = true;
  const revision = layout.revision;
  try {
    const pose = motion.sample(now, running || music?.active, celebrationEnds, reduced.matches);
    if (!reduced.matches && music) {
      pose.musicNod = music.nod;
      pose.musicTilt = music.tilt;
    }
    paint(pose, layout.folded, effects.sample(now, pose, running, reduced.matches));
    bytes.set(context.getImageData(0, 0, canvas.width, canvas.height).data, 4);
    const cursor = await core.invoke("desktop_pet_frame", bytes);
    if (!layout?.visible || revision !== layout.revision || !cursor) return;
    const time = performance.now();
    if (inputTick != null && cursor.inputTick != null && inputTick !== cursor.inputTick) motion.activity(time);
    inputTick = cursor.inputTick;
    music = cursor.music ?? null;
    motion.observePointer(time, { x: cursor.x * PET_WIDTH, y: cursor.y * PET_HEIGHT });
  } catch (error) {
    if (revision === layout?.revision) failed = true;
    console.error("Could not present the Eureka pet frame:", error);
  } finally {
    sending = false;
    queueFrame();
  }
}

function draw(now) {
  frame = undefined;
  if (!layout?.visible || document.hidden || failed) return;
  if (now - lastPaint >= (reduced.matches ? 60 : 30)) {
    lastPaint = now;
    void sendFrame(now);
  } else queueFrame();
}

function queueFrame() {
  if (paint && layout?.visible && !document.hidden && !sending && !failed && frame === undefined) {
    frame = requestAnimationFrame(draw);
  }
}

function setPreferences(preferences) {
  effects.configure(preferences);
  const skin = preferences.skin === "custom" ? preferences.customSkin : petSkins[preferences.skin];
  paint = createMeltycatPainter(context, skin);
  if (!preferences.music) music = null;
  queueFrame();
}

function setLayout(next) {
  const wasVisible = layout?.visible;
  layout = next;
  failed = false;
  if (Boolean(wasVisible) !== next.visible) effects.perch(next.visible, performance.now());
  if (next.visible) {
    canvas.width = next.width;
    canvas.height = next.height;
    bytes = new Uint8Array(4 + next.width * next.height * 4);
    new DataView(bytes.buffer).setUint32(0, next.revision, true);
    if (!wasVisible) motion.activity(performance.now());
    queueFrame();
  } else {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    inputTick = undefined;
    music = null;
    motion.leave();
  }
}

document.addEventListener("visibilitychange", queueFrame);

try {
  await event.listen("desktop-pet-layout", ({ payload }) => setLayout(payload), { target });
  await event.listen("desktop-pet-activity", ({ payload }) => {
    running = payload.running;
    if (payload.completed) {
      const now = performance.now();
      celebrationEnds = now + 2000;
      motion.activity(now);
    }
    queueFrame();
  }, { target });
  await event.listen("desktop-pet-preferences", ({ payload }) => setPreferences(payload), { target });
  await event.listen("desktop-pet-trash", () => {
    if (layout?.visible && !reduced.matches) effects.onTrash(performance.now());
  }, { target });
  await event.listen("desktop-pet-encounter-preview", ({ payload }) => {
    if (layout?.visible && !reduced.matches) effects.playEncounter(performance.now(), payload);
  }, { target });
  const preferences = await core.invoke("desktop_pet_ready");
  // A setting changed while waiting for the startup response takes precedence.
  if (!paint) setPreferences(preferences);
} catch (error) {
  console.error("Could not start the Eureka pet renderer:", error);
}
