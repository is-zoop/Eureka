use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const MAX_FILE_BYTES: usize = 128 * 1024;
pub const MAX_ENCOUNTERS: usize = 12;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
enum LocalizedText {
    Plain(String),
    Translated(BTreeMap<String, String>),
}

impl LocalizedText {
    fn valid(&self, max: usize) -> bool {
        match self {
            Self::Plain(text) => valid_text(text, max),
            Self::Translated(texts) => {
                !texts.is_empty()
                    && texts.len() <= 20
                    && texts.values().all(|text| valid_text(text, max))
            }
        }
    }
}

fn valid_text(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= max
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Encounter {
    format: String,
    #[serde(rename = "formatVersion")]
    format_version: u32,
    pub id: String,
    version: String,
    name: LocalizedText,
    description: Option<LocalizedText>,
    author: String,
    trigger: Trigger,
    #[serde(default)]
    assets: Vec<Asset>,
    choreography: Choreography,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct EncounterEntry {
    pub encounter: Encounter,
    pub enabled: bool,
}

#[derive(Serialize)]
pub struct EncounterSummary {
    id: String,
    name: LocalizedText,
    description: Option<LocalizedText>,
    author: String,
    enabled: bool,
}

impl EncounterEntry {
    pub fn summary(&self) -> EncounterSummary {
        let item = &self.encounter;
        EncounterSummary {
            id: item.id.clone(),
            name: item.name.clone(),
            description: item.description.clone(),
            author: item.author.clone(),
            enabled: self.enabled,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Trigger {
    event: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Asset {
    id: String,
    width: f64,
    height: f64,
    shapes: Vec<Shape>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Shape {
    path: String,
    fill: Option<String>,
    stroke: Option<String>,
    line_width: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Choreography {
    style: String,
    sequence: Vec<Step>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
enum Step {
    Key {
        at: f64,
        asset: String,
        x: f64,
        y: f64,
        opacity: Option<f64>,
        rotation: Option<f64>,
        ease: Option<Ease>,
    },
    Cue {
        at: f64,
        cat: Cue,
        level: Option<u8>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Ease {
    Linear,
    In,
    Out,
    InOut,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Cue {
    Attend,
    Peek,
    Doze,
    Release,
}

impl Encounter {
    pub fn parse(text: &str) -> Result<Self, &'static str> {
        if text.len() > MAX_FILE_BYTES {
            return Err("invalidEncounter");
        }
        let encounter = serde_json::from_str::<Self>(text.trim_start_matches('\u{feff}'))
            .map_err(|_| "invalidEncounter")?;
        encounter
            .valid()
            .then_some(encounter)
            .ok_or("invalidEncounter")
    }

    pub fn valid(&self) -> bool {
        if self.format != "meltycat-encounter"
            || self.format_version != 1
            || !valid_id(&self.id)
            || matches!(self.id.as_str(), "crab" | "paper-ball")
            || !valid_text(&self.version, 32)
            || !self.name.valid(40)
            || self
                .description
                .as_ref()
                .is_some_and(|text| !text.valid(400))
            || !valid_text(&self.author, 80)
            || self.trigger.event != "trash"
            || self.assets.len() > 1
            || self.assets.iter().any(|asset| !asset.valid())
            || self.choreography.style != "scripted"
            || !(1..=64).contains(&self.choreography.sequence.len())
        {
            return false;
        }
        let mut last = 0.0;
        for step in &self.choreography.sequence {
            let at = match step {
                Step::Key {
                    at,
                    asset,
                    x,
                    y,
                    opacity,
                    rotation,
                    ..
                } if self.assets.first().is_some_and(|item| item.id == *asset)
                    && (-400.0..=400.0).contains(x)
                    && (-400.0..=400.0).contains(y)
                    && opacity.is_none_or(|value| (0.0..=1.0).contains(&value))
                    && rotation.is_none_or(|value| (-3600.0..=3600.0).contains(&value)) =>
                {
                    *at
                }
                Step::Cue {
                    at,
                    cat: Cue::Attend,
                    level: Some(0..=2),
                } => *at,
                Step::Cue {
                    at,
                    cat: Cue::Peek | Cue::Doze | Cue::Release,
                    ..
                } => *at,
                _ => return false,
            };
            if !(last..=30.0).contains(&at) {
                return false;
            }
            last = at;
        }
        last > 0.0
    }
}

impl Asset {
    fn valid(&self) -> bool {
        valid_id(&self.id)
            && (1.0..=200.0).contains(&self.width)
            && (1.0..=200.0).contains(&self.height)
            && (1..=16).contains(&self.shapes.len())
            && self.shapes.iter().all(|shape| {
                (shape.fill.is_some() || shape.stroke.is_some())
                    && shape
                        .fill
                        .iter()
                        .chain(&shape.stroke)
                        .all(|color| crate::desktop_pet_preferences::valid_color(color))
                    && shape
                        .line_width
                        .is_none_or(|width| (0.0..=20.0).contains(&width))
                    && crate::desktop_pet_preferences::path_shape(&shape.path).is_some()
            })
    }
}
