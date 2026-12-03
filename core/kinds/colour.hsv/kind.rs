pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    // One turn of hue goes red, yellow, green, cyan, blue, magenta, red.
    let hue = p.value(IN_HUE);
    let hue = (hue - (hue as i32) as f32) * 6.0;
    let hue = if hue < 0.0 { hue + 6.0 } else { hue };
    let (saturation, value) = (p.value(IN_SATURATION), p.value(IN_VALUE));
    let part = |offset: f32| {
        let k = (offset + hue) % 6.0;
        let ramp = k.min(4.0 - k).clamp(0.0, 1.0);
        value * (1.0 - saturation * ramp)
    };
    p.set_colour(OUT_COLOUR, [part(5.0), part(3.0), part(1.0), p.value(IN_ALPHA)]);
}
