// The perch and drawing coordinates match MeltyCat's shorthair (MIT).
const WIDTH: f64 = 224.0;
const HEIGHT: f64 = 190.0;
const CORNER_X: f64 = 152.0;
const CORNER_Y: f64 = 72.0;
const FOLDED_RIGHT: f64 = 169.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Perch {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub folded: bool,
}

pub fn place(right: i32, top: i32, work: [i32; 4], dpi: f64) -> Option<Perch> {
    let [left, ceiling, limit, floor] = work.map(f64::from);
    let (right, top) = (f64::from(right), f64::from(top));
    if right <= left || right > limit + 2.0 || top >= floor || !dpi.is_finite() || dpi <= 0.0 {
        return None;
    }
    let scale = dpi
        .min((top - ceiling) / CORNER_Y)
        .min((floor - top) / (HEIGHT - CORNER_Y))
        .min((limit - left) / WIDTH);
    if scale < dpi * 0.3 {
        return None;
    }

    let x = right - CORNER_X * scale;
    if x < left {
        return None;
    }
    let folded = x + WIDTH * scale > limit;
    let x = if folded {
        x.min(limit - FOLDED_RIGHT * scale)
    } else {
        x
    };
    Some(Perch {
        x: x.round() as i32,
        y: (top - CORNER_Y * scale).round() as i32,
        width: (WIDTH * scale).round() as i32,
        height: (HEIGHT * scale).round() as i32,
        folded,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anchors_the_paws_to_the_frame_with_the_head_above_and_tail_beyond_its_corner() {
        let perch = place(1500, 200, [0, 0, 1920, 1040], 1.0).unwrap();
        assert_eq!(
            perch,
            Perch {
                x: 1348,
                y: 128,
                width: 224,
                height: 190,
                folded: false
            }
        );
        assert_eq!((perch.x + 152, perch.y + 72), (1500, 200));
        let moved = place(1610, 260, [0, 0, 1920, 1040], 1.0).unwrap();
        assert_eq!((moved.x - perch.x, moved.y - perch.y), (110, 60));
    }

    #[test]
    fn folds_at_the_screen_edge_and_uses_the_corner_monitor_dpi() {
        let perch = place(0, 300, [-1920, 100, 0, 1180], 1.5).unwrap();
        assert!(perch.folded);
        assert_eq!(
            (perch.x, perch.y, perch.width, perch.height),
            (-254, 192, 336, 285)
        );
    }

    #[test]
    fn scales_to_fit_small_headroom_and_hides_when_there_is_no_ledge() {
        let work = [0, 0, 1600, 860];
        let perch = place(1300, 36, work, 1.0).unwrap();
        assert_eq!(
            perch,
            Perch {
                x: 1224,
                y: 0,
                width: 112,
                height: 95,
                folded: false
            }
        );
        assert_eq!(place(1300, 0, work, 1.0), None);
        assert_eq!(place(1300, -8, work, 1.0), None);
    }
}
