use serde::Serialize;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicMotion {
    pub active: bool,
    pub nod: f64,
    pub tilt: f64,
}

#[cfg(windows)]
extern "C" {
    fn eureka_pet_music_supported() -> i32;
    fn eureka_pet_music_create() -> *mut std::ffi::c_void;
    fn eureka_pet_music_stop(player: *mut std::ffi::c_void);
    fn eureka_pet_music_read(player: *mut std::ffi::c_void, nod: &mut f64, tilt: &mut f64) -> i32;
}

pub fn available() -> bool {
    #[cfg(windows)]
    {
        unsafe { eureka_pet_music_supported() != 0 }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[derive(Default)]
pub struct PetMusic {
    // The player lives behind PetState's mutex. Its native worker owns the
    // Spotify capture, and only the derived motion leaves the process.
    #[cfg(windows)]
    player: Option<usize>,
}

impl PetMusic {
    pub fn sample(&mut self, enabled: bool) -> MusicMotion {
        let mut motion = MusicMotion::default();
        #[cfg(windows)]
        if enabled && available() {
            let player = *self
                .player
                .get_or_insert_with(|| unsafe { eureka_pet_music_create() } as usize);
            if player != 0 {
                motion.active = unsafe {
                    eureka_pet_music_read(player as _, &mut motion.nod, &mut motion.tilt) != 0
                };
            }
        } else {
            self.stop();
        }
        #[cfg(not(windows))]
        let _ = enabled;
        motion
    }

    pub fn stop(&mut self) {
        #[cfg(windows)]
        if let Some(player) = self.player.take().filter(|player| *player != 0) {
            unsafe { eureka_pet_music_stop(player as _) };
        }
    }
}

impl Drop for PetMusic {
    fn drop(&mut self) {
        self.stop();
    }
}
