import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PetEffects } from "../../desktop/ui/meltycat-effects.js";
import { parseMeltycatPath } from "../../desktop/ui/meltycat-path.js";
import { petSkins } from "../../desktop/ui/pet-skins.js";

const pose = () => ({ alert: 1, eyeOpen: 1, headLift: 0, brace: 0 });

test("Pet settings is the last item in the Application nav group and uses the shared settings layout", () => {
  const nav = readFileSync("features/settings/ui/SettingsPage.tsx", "utf8");
  const settings = readFileSync("features/pets/ui/PetSettings.tsx", "utf8");
  assert.match(nav, /id: "remote" as const, label: t\("remote.title"\).*\n\s*\.\.\.\(petAvailable \? \[\{ id: "pet".*\n\s*\],/);
  assert.match(settings, /<SettingsLayout .*<SettingsSection/s);
  assert.doesNotMatch(settings, /setDesktopPetVisibility|href=|pets\.show|pets\.hide/);
  assert.match(settings, /previewEncounter: "paper-ball"/);
  assert.match(settings, /accept="\.meltyencounter,application\/json"/);
});

test("all nine built-in skin files have the supported vector commands and shape variants", () => {
  const skins = Object.values(petSkins);
  assert.equal(skins.length, 9);
  assert.equal(skins.filter(({ body }) => body === "longhair").length, 4);
  for (const skin of skins) {
    for (const mark of skin.marks ?? []) {
      const shape = parseMeltycatPath(mark.path);
      assert.equal(shape[0][0], "M", skin.name);
      for (const alternate of [mark.asleep, mark.braced].filter(Boolean)) {
        assert.deepEqual(parseMeltycatPath(alternate).map(([kind]) => kind), shape.map(([kind]) => kind), skin.name);
      }
    }
  }
});

test("arrival smoke obeys quiet, always, off and reduced motion", () => {
  const fx = new PetEffects();
  fx.perch(true, 0);
  assert.ok(fx.sample(100, pose(), false, false).smoke < 1);
  assert.equal(fx.sample(100, pose(), false, true).smoke, 1);
  fx.perch(false, 1000);
  fx.perch(true, 2000);
  assert.equal(fx.sample(2100, pose(), false, false).smoke, 1);
  fx.configure({ poof: "always" });
  fx.perch(false, 3000);
  fx.perch(true, 3200);
  assert.ok(fx.sample(3300, pose(), false, false).smoke < 1);
  fx.configure({ poof: "off" });
  assert.equal(fx.sample(3300, pose(), false, false).smoke, 1);
});

test("crab and paper ball appear only when their corresponding settings are on", () => {
  const fx = new PetEffects();
  fx.onTrash(50);
  assert.equal(fx.sample(700, pose(), true, false).paper, Infinity);
  assert.equal(fx.sample(8000, pose(), true, false).crab, null);
  fx.configure({ crab: true, paperBall: true });
  fx.sample(9000, pose(), true, false);
  assert.ok(fx.sample(16_000, pose(), true, false).crab);
  fx.onTrash(16_000);
  const reaction = pose();
  assert.ok(fx.sample(16_700, reaction, false, false).paper < Infinity);
  assert.ok(reaction.headLift < 0);
  fx.configure({ crab: false, paperBall: false });
  assert.deepEqual(fx.sample(16_701, pose(), false, false), { catAlpha: 1, smoke: 1, crab: null, paper: Infinity, encounter: null });
});

test("custom scenes react to the Recycle Bin and can be tried while disabled", () => {
  const fx = new PetEffects();
  const encounter = {
    id: "leaf", assets: [],
    choreography: { sequence: [{ at: 0, cat: "attend", level: 2 }, { at: 2, cat: "release" }] },
  };
  fx.configure({ encounters: [{ encounter, enabled: false }] });
  const disabled = pose();
  fx.onTrash(10);
  fx.sample(20, disabled, false, false);
  assert.equal(disabled.brace, 0);
  fx.playEncounter(30, "leaf");
  const preview = pose();
  fx.sample(40, preview, false, false);
  assert.equal(preview.brace, 0.6);
  fx.configure({ encounters: [{ encounter, enabled: true }] });
  fx.sample(3000, pose(), false, false);
  fx.onTrash(3010);
  const enabled = pose();
  fx.sample(3020, enabled, false, false);
  assert.equal(enabled.brace, 0.6);
});

async function startPetRenderer() {
  const script = readFileSync(new URL("../../desktop/ui/pet.js", import.meta.url), "utf8")
    .replace(/^import .*;\r?$/gm, "");
  const listeners = new Map();
  const queuedFrames = [];
  const paintedSkins = [];
  const startup = Promise.withResolvers();
  const registration = Promise.withResolvers();
  const logErrors = [];
  const renderer = runInNewContext(`(async () => { ${script}\n })()`, {
    console: { error: (...args) => logErrors.push(args) },
    PET_HEIGHT: 2,
    PET_WIDTH: 2,
    MeltycatMotion: class {
      sample() { return {}; }
      activity() {}
    },
    PetEffects: class {
      configure() {}
      perch() {}
      sample() { return {}; }
    },
    petSkins,
    createMeltycatPainter: (_context, skin = petSkins["orange-tabby"]) => () => paintedSkins.push(skin),
    performance: { now: () => 0 },
    requestAnimationFrame: (callback) => queuedFrames.push(callback),
    document: {
      addEventListener() {},
      createElement: () => ({ getContext: () => ({
        getImageData: () => ({ data: new Uint8Array(16) }),
      }) }),
    },
    window: {
      matchMedia: () => ({ matches: false }),
      __TAURI__: {
        core: { invoke: async (command) => {
          if (command === "desktop_pet_ready") {
            registration.resolve();
            return startup.promise;
          }
          assert.equal(command, "desktop_pet_frame");
          return null;
        } },
        event: { listen: async (name, listener) => { listeners.set(name, listener); } },
      },
    },
  });
  await registration.promise;
  return { renderer, startup, listeners, queuedFrames, paintedSkins, logErrors };
}

test("the first frame uses the saved skin from the startup response", async () => {
  const pet = await startPetRenderer();
  pet.listeners.get("desktop-pet-layout")({ payload: { visible: true, width: 2, height: 2, revision: 1 } });
  assert.equal(pet.queuedFrames.length, 0);
  pet.startup.resolve({ skin: "tuxedo" });
  await pet.renderer;
  pet.queuedFrames.shift()(40);
  assert.deepEqual(pet.paintedSkins, [petSkins.tuxedo]);
  assert.deepEqual(pet.logErrors, []);
});

test("a live skin change is kept if it arrives while startup is waiting", async () => {
  const pet = await startPetRenderer();
  pet.listeners.get("desktop-pet-preferences")({ payload: { skin: "ragdoll" } });
  pet.startup.resolve({ skin: "tuxedo" });
  await pet.renderer;
  pet.listeners.get("desktop-pet-layout")({ payload: { visible: true, width: 2, height: 2, revision: 1 } });
  pet.queuedFrames.shift()(40);
  assert.deepEqual(pet.paintedSkins, [petSkins.ragdoll]);
  assert.deepEqual(pet.logErrors, []);
});
