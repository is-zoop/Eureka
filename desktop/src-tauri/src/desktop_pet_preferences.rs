use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::desktop_pet_encounters::{Encounter, EncounterEntry, EncounterSummary, MAX_ENCOUNTERS};

const MAX_SKIN_BYTES: usize = 512 * 1024;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SkinChoice {
    Ragdoll,
    RagdollMix,
    MaineCoon,
    Siberian,
    #[default]
    OrangeTabby,
    Black,
    LiHua,
    ClassicTuxedo,
    Tuxedo,
    Custom,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PoofMode {
    #[default]
    Quiet,
    Always,
    Off,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PetPreferences {
    pub skin: SkinChoice,
    pub poof: PoofMode,
    pub crab: bool,
    pub paper_ball: bool,
    pub music: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_skin: Option<Value>,
    pub encounters: Vec<EncounterEntry>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum PetChange {
    Skin(SkinChoice),
    ImportSkin(String),
    Poof(PoofMode),
    Crab(bool),
    PaperBall(bool),
    Music(bool),
    ImportEncounter(String),
    EnableEncounter { id: String, enabled: bool },
    RemoveEncounter(String),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetSettingsView {
    skin: SkinChoice,
    poof: PoofMode,
    crab: bool,
    paper_ball: bool,
    music: bool,
    music_available: bool,
    custom_skin_name: Option<String>,
    encounters: Vec<EncounterSummary>,
}

impl PetPreferences {
    pub fn apply(&mut self, change: PetChange, music_available: bool) -> Result<(), &'static str> {
        match change {
            PetChange::Skin(SkinChoice::Custom) if self.custom_skin.is_none() => {
                return Err("invalidSkin")
            }
            PetChange::Skin(skin) => self.skin = skin,
            PetChange::ImportSkin(text) => {
                if text.len() > MAX_SKIN_BYTES {
                    return Err("invalidSkin");
                }
                let mut skin = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}'))
                    .map_err(|_| "invalidSkin")?;
                validate_skin(&mut skin).ok_or("invalidSkin")?;
                self.custom_skin = Some(skin);
                self.skin = SkinChoice::Custom;
            }
            PetChange::Poof(mode) => self.poof = mode,
            PetChange::Crab(enabled) => self.crab = enabled,
            PetChange::PaperBall(enabled) => self.paper_ball = enabled,
            PetChange::Music(true) if !music_available => return Err("musicUnavailable"),
            PetChange::Music(enabled) => self.music = enabled,
            PetChange::ImportEncounter(text) => {
                let encounter = Encounter::parse(&text)?;
                if let Some(existing) = self
                    .encounters
                    .iter_mut()
                    .find(|entry| entry.encounter.id == encounter.id)
                {
                    existing.encounter = encounter;
                } else {
                    if self.encounters.len() >= MAX_ENCOUNTERS {
                        return Err("encounterLimit");
                    }
                    self.encounters.push(EncounterEntry {
                        encounter,
                        enabled: true,
                    });
                }
            }
            PetChange::EnableEncounter { id, enabled } => {
                let entry = self
                    .encounters
                    .iter_mut()
                    .find(|entry| entry.encounter.id == id)
                    .ok_or("invalidEncounter")?;
                entry.enabled = enabled;
            }
            PetChange::RemoveEncounter(id) => {
                self.encounters.retain(|entry| entry.encounter.id != id)
            }
        }
        Ok(())
    }

    pub fn validate_saved(&mut self) {
        let mut ids = std::collections::HashSet::new();
        self.encounters.retain(|entry| {
            ids.len() < MAX_ENCOUNTERS
                && entry.encounter.valid()
                && ids.insert(entry.encounter.id.clone())
        });
        self.custom_skin = self.custom_skin.take().and_then(|mut skin| {
            if validate_skin(&mut skin).is_some()
                && serde_json::to_vec(&skin).ok()?.len() <= MAX_SKIN_BYTES
            {
                Some(skin)
            } else {
                None
            }
        });
        if self.skin == SkinChoice::Custom && self.custom_skin.is_none() {
            self.skin = SkinChoice::default();
        }
    }

    pub fn plays_on_trash(&self) -> bool {
        self.paper_ball || self.encounters.iter().any(|entry| entry.enabled)
    }

    pub fn can_preview(&self, id: &str) -> bool {
        id == "paper-ball" || self.encounters.iter().any(|entry| entry.encounter.id == id)
    }

    pub fn view(&self, music_available: bool) -> PetSettingsView {
        PetSettingsView {
            skin: self.skin,
            poof: self.poof,
            crab: self.crab,
            paper_ball: self.paper_ball,
            music: self.music,
            music_available,
            custom_skin_name: self
                .custom_skin
                .as_ref()
                .and_then(|skin| skin["name"].as_str())
                .map(str::to_owned),
            encounters: self
                .encounters
                .iter()
                .map(EncounterEntry::summary)
                .collect(),
        }
    }
}

fn color(value: &Value) -> bool {
    value.as_str().is_some_and(valid_color)
}

pub fn valid_color(text: &str) -> bool {
    matches!(text.len(), 7 | 9)
        && text.starts_with('#')
        && text[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

// Accept the SVG command subset in the MeltyCat format. Coordinates, path
// length and command count are bounded before any data reaches Canvas.
pub fn path_shape(path: &str) -> Option<Vec<u8>> {
    if path.len() > 8000 || !path.is_ascii() {
        return None;
    }
    let bytes = path.as_bytes();
    let mut i = 0;
    let mut command = 0u8;
    let mut shape = Vec::new();
    let skip = |i: &mut usize| {
        while bytes
            .get(*i)
            .is_some_and(|b| b.is_ascii_whitespace() || *b == b',')
        {
            *i += 1;
        }
    };
    loop {
        skip(&mut i);
        let Some(&byte) = bytes.get(i) else {
            break;
        };
        if byte.is_ascii_alphabetic() {
            command = byte.to_ascii_uppercase();
            i += 1;
        }
        if shape.is_empty() && command != b'M' {
            return None;
        }
        let arity = match command {
            b'M' | b'L' => 2,
            b'H' | b'V' => 1,
            b'Q' => 4,
            b'C' => 6,
            b'Z' => 0,
            _ => return None,
        };
        shape.push(match command {
            b'H' | b'V' => b'L',
            other => other,
        });
        if shape.len() > 400 {
            return None;
        }
        for _ in 0..arity {
            skip(&mut i);
            let start = i;
            if matches!(bytes.get(i), Some(b'+' | b'-')) {
                i += 1;
            }
            while bytes.get(i).is_some_and(u8::is_ascii_digit) {
                i += 1;
            }
            if bytes.get(i) == Some(&b'.') {
                i += 1;
                while bytes.get(i).is_some_and(u8::is_ascii_digit) {
                    i += 1;
                }
            }
            if matches!(bytes.get(i), Some(b'e' | b'E')) {
                i += 1;
                if matches!(bytes.get(i), Some(b'+' | b'-')) {
                    i += 1;
                }
                while bytes.get(i).is_some_and(u8::is_ascii_digit) {
                    i += 1;
                }
            }
            let number = path[start..i].parse::<f64>().ok()?;
            if !number.is_finite() || number.abs() > 500.0 {
                return None;
            }
        }
        command = match command {
            b'M' => b'L',
            b'Z' => 0,
            other => other,
        };
    }
    (!shape.is_empty()).then_some(shape)
}

fn validate_marks(values: &mut Value, longhair: bool, accessories: bool) -> Option<()> {
    let marks = values.as_array_mut()?;
    if marks.len() > 200 {
        return None;
    }
    for mark in marks {
        let mark = mark.as_object_mut()?;
        let part = mark.get("part")?.as_str()?;
        let space = mark.get("space")?.as_str()?;
        let head = matches!(space, "ear" | "head" | "skull");
        let allowed = match part {
            "head" => head,
            "ear" => longhair && space == "ear",
            "body" => space == "body",
            "ruff" => longhair && space == "body",
            "tail" => (longhair || accessories) && space == "tail",
            "paws" | "farPaw" | "nearPaw" => matches!(space, "body" | "foot"),
            _ => false,
        };
        if !allowed
            || (accessories && !matches!(part, "head" | "body" | "tail"))
            || !color(mark.get("color")?)
        {
            return None;
        }
        let shape = path_shape(mark.get("path")?.as_str()?)?;
        for name in ["asleep", "braced"] {
            if let Some(value) = mark.get(name) {
                if path_shape(value.as_str()?)? != shape {
                    return None;
                }
            }
        }
        if let Some(mirror) = mark.get("mirror") {
            if mirror.as_bool()? && !head {
                return None;
            }
        }
        if let Some(side) = mark.get("side") {
            if !matches!(side.as_str()?, "left" | "right") {
                return None;
            }
        }
        if let Some(depth) = mark.get_mut("depth") {
            *depth = Value::from(depth.as_f64()?.clamp(0.0, 30.0));
        }
        if let Some(layer) = mark.get("layer") {
            if !matches!(layer.as_str()?, "front" | "back") {
                return None;
            }
        }
        if let Some(at) = mark.get_mut("at") {
            *at = Value::from(at.as_f64()?.clamp(0.0, 24.0));
        }
        if let Some(dome) = mark.get_mut("dome") {
            let dome = dome.as_object_mut()?;
            for key in ["center", "radius"] {
                let coords = dome.get_mut(key)?.as_array_mut()?;
                if coords.len() != 2 {
                    return None;
                }
                for coord in coords {
                    *coord = Value::from(
                        coord
                            .as_f64()?
                            .clamp(if key == "radius" { 1.0 } else { -500.0 }, 500.0),
                    );
                }
            }
            for key in ["height", "base"] {
                if let Some(value) = dome.get_mut(key) {
                    *value = Value::from(value.as_f64()?.clamp(0.0, 30.0));
                } else if key == "height" {
                    return None;
                }
            }
            dome.retain(|key, _| matches!(key.as_str(), "center" | "radius" | "height" | "base"));
        }
        mark.retain(|key, _| {
            matches!(
                key.as_str(),
                "part"
                    | "space"
                    | "color"
                    | "path"
                    | "asleep"
                    | "braced"
                    | "mirror"
                    | "side"
                    | "depth"
                    | "layer"
                    | "at"
                    | "dome"
            )
        });
    }
    Some(())
}

fn validate_skin(skin: &mut Value) -> Option<()> {
    let skin = skin.as_object_mut()?;
    if skin.get("formatVersion")?.as_f64()? != 1.0
        || skin
            .get("format")
            .is_some_and(|v| v.as_str() != Some("meltycat-skin"))
    {
        return None;
    }
    let longhair = match skin.get("body")?.as_str()? {
        "longhair" => true,
        "shorthair" => false,
        _ => return None,
    };
    let name: String = skin
        .get("name")?
        .as_str()?
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(40)
        .collect();
    if name.is_empty() {
        return None;
    }
    skin.insert("name".into(), Value::String(name));
    for (key, allowed) in [("ears", ["plain", "tufted"]), ("face", ["fluffy", "round"])] {
        if let Some(value) = skin.get(key) {
            if !allowed.contains(&value.as_str()?) {
                return None;
            }
        }
    }
    for (key, min, max) in [("faceOutlineWidth", 0.5, 2.0), ("eyeShine", 0.0, 1.0)] {
        if let Some(value) = skin.get_mut(key) {
            *value = Value::from(value.as_f64()?.clamp(min, max));
        }
    }
    if let Some(paws) = skin.get("missingFrontPaws") {
        let paws = paws.as_array()?;
        if paws.len() > 2
            || paws
                .iter()
                .any(|paw| !matches!(paw.as_str(), Some("left" | "right")))
        {
            return None;
        }
    }
    let palette = skin.get_mut("palette")?.as_object_mut()?;
    palette.retain(|key, _| {
        matches!(
            key.as_str(),
            "coat"
                | "iris"
                | "face"
                | "ear"
                | "tail"
                | "ruff"
                | "outline"
                | "ruffEdge"
                | "faceOutline"
                | "pupil"
                | "eyelid"
                | "whisker"
                | "crease"
                | "mouth"
        )
    });
    if !palette.contains_key("coat")
        || !palette.contains_key("iris")
        || palette.values().any(|paint| !color(paint))
    {
        return None;
    }
    if let Some(marks) = skin.get_mut("marks") {
        validate_marks(marks, longhair, false)?;
    }
    if let Some(accessories) = skin.get_mut("accessories") {
        validate_marks(accessories, longhair, true)?;
    }
    if let Some(bands) = skin.get_mut("tailBands") {
        let bands = bands.as_array_mut()?;
        if bands.len() > 24 || (longhair && !bands.is_empty()) {
            return None;
        }
        for band in bands {
            let band = band.as_object_mut()?;
            if !color(band.get("color")?) {
                return None;
            }
            let span = band.get("span")?.as_array()?;
            if span.len() != 2 || span[0].as_u64()? >= span[1].as_u64()? || span[1].as_u64()? > 24 {
                return None;
            }
            band.retain(|key, _| matches!(key.as_str(), "span" | "color"));
        }
    }
    skin.retain(|key, _| {
        matches!(
            key.as_str(),
            "format"
                | "formatVersion"
                | "name"
                | "body"
                | "ears"
                | "face"
                | "faceOutlineWidth"
                | "eyeShine"
                | "missingFrontPaws"
                | "palette"
                | "marks"
                | "accessories"
                | "tailBands"
        )
    });
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_meltycat_skin_and_preserves_the_previous_one_after_invalid_import() {
        let mut config = PetPreferences::default();
        let skin = r##"{"formatVersion":1,"name":"Test cat","body":"shorthair","palette":{"coat":"#ABABAB","iris":"#123456"},"marks":[{"part":"head","space":"head","color":"#456789","path":"M0,0 l1,-2Z"}]}"##;
        config
            .apply(PetChange::ImportSkin(skin.into()), true)
            .unwrap();
        assert_eq!(config.skin, SkinChoice::Custom);
        assert_eq!(
            config.view(true).custom_skin_name.as_deref(),
            Some("Test cat")
        );
        assert_eq!(
            config.apply(PetChange::ImportSkin(skin.replace("l1,-2", "A1,2")), true),
            Err("invalidSkin")
        );
        assert_eq!(
            config.view(true).custom_skin_name.as_deref(),
            Some("Test cat")
        );
    }

    #[test]
    fn validates_and_updates_imported_encounters_without_losing_their_enabled_state() {
        let file = r##"{"format":"meltycat-encounter","formatVersion":1,"id":"falling-leaf","version":"1.0","name":{"en":"Leaf"},"author":"Test","trigger":{"event":"trash"},"assets":[{"id":"leaf","width":10,"height":10,"shapes":[{"path":"M1 1 L5 1 L3 8 Z","fill":"#458945"}]}],"choreography":{"style":"scripted","sequence":[{"at":0,"asset":"leaf","x":40,"y":-20},{"at":1,"cat":"attend","level":2},{"at":2,"cat":"release"}]}}"##;
        let mut preferences = PetPreferences::default();
        preferences
            .apply(PetChange::ImportEncounter(file.into()), true)
            .unwrap();
        assert!(preferences.plays_on_trash());
        preferences
            .apply(
                PetChange::EnableEncounter {
                    id: "falling-leaf".into(),
                    enabled: false,
                },
                true,
            )
            .unwrap();
        preferences
            .apply(PetChange::ImportEncounter(file.replace("1.0", "1.1")), true)
            .unwrap();
        assert!(!preferences.plays_on_trash());
        assert!(preferences.can_preview("falling-leaf"));
        assert!(preferences
            .apply(
                PetChange::ImportEncounter(file.replace("\"at\":2", "\"at\":0")),
                true
            )
            .is_err());
        let stored = serde_json::to_vec(&preferences).unwrap();
        let mut reloaded: PetPreferences = serde_json::from_slice(&stored).unwrap();
        reloaded.validate_saved();
        assert_eq!(reloaded.encounters.len(), 1);
        assert!(!reloaded.plays_on_trash());
    }
}
