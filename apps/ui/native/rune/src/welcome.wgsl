fn glow(d: f32) -> f32 { return exp2(-d*d); }

// `#rrggbb` as a number. Rune's compiler has no word for `unpack4x8unorm` in Metal's language.
fn unpacked(color: f32) -> vec3f {
    return vec3f((vec3<u32>(u32(color)) >> vec3<u32>(16u, 8u, 0u)) & vec3<u32>(255u)) / 255.;
}

// Warm silk with a narrow illuminated edge and a much softer violet penumbra.
fn ribbon(d: f32, width: f32, focus: f32) -> vec3f {
    let q = d / width;
    var light = vec3f(.24, .12, .43) * glow(q * .55 - .25);
    light = mix(light, vec3f(.91, .30, .50), glow(q * 1.03));
    light = mix(light, vec3f(1., .56, .26), glow(q * 1.87 + .20));
    return mix(light, vec3f(1., .89, .61), focus * glow(q * 4.1 + .34));
}

// Position is in device pixels. Keep the curve in window coordinates as the screen changes.
fn welcome(pixel: vec2f) -> vec4f {
    var p = ((pixel - u.rect.xy) / u.rect.zw - .5) * vec2f(1., -1.);
    let x = p.x;
    let t = u.light.z;
    let open = smoothstep(.08, 2.60, t);
    let settle = smoothstep(2.4, u.light.w, t);
    let wave = sin(5.2*x - t*1.35);
    let bend = .27*x + .45*x*x + .066*sin(3.8*x + t*.78);
    let spread = .335 * open;
    let fold = .052*wave + .026*sin(8.*x - t*1.9);
    let width = .052 + .065*open + .028*wave;
    let sweep = glow((x + .63 - t*.43)*2.65);
    let ink = vec3f(.040, .035, .043);
    // The ribbons separate on the first chord and settle along the website's upward curve.
    let lower = p.y - mix(bend - spread - fold, .32*x - .31, settle);
    let right = (.462 - x) * 1.6 + (1. - settle) * .91;
    // Smooth minimum keeps a constant width as the band turns up the right edge.
    let d = -log2(exp2(-10.*lower) + exp2(-10.*right)) * .1;
    let strength = .44 + .34*sweep + .48*open;
    var light = ribbon(d, width, .44 + .50*sweep) * min(1., strength);
    let edge = d + .048 + .12*wave;
    light += ribbon(edge, width*.42, .78) * (.19 + .10*wave) * (1.-settle);
    light += vec3f(.24, .12, .07) * glow(edge*130.) * sweep * (1.-settle);
    light += ribbon(bend - p.y + spread + .14*open - fold, .07 + .13*open, .23) *
        (.16 + .28*sweep) * (1.0 - settle);
    // Clear the centre before the mark resolves so its silhouette stays legible.
    light *= smoothstep(-.4, .55, t*.88 - x);
    p.x *= u.rect.z / u.rect.w;
    let radius = length(p);
    light *= mix(1., smoothstep(.052, .38, radius), smoothstep(.21, 1.22, t));
    light += vec3f(.18, .067, .035) * glow(radius*4.) * glow((t-1.82)*.83);
    // Keep the settled curve in place as the picker changes the two ends of the light.
    if (u.shape.x > 0.) {
        let start = unpacked(u.shape.x);
        let end = unpacked(u.shape.y);
        let tint = mix(start, end, smoothstep(.06, .48, x));
        let intensity = max(light.r, max(light.g, light.b));
        light = mix(tint, vec3f(1.), smoothstep(.57, .88, light.g) * .68) * intensity
            + tint * .045;
    }
    let rgb = ink + light * (.10 + .90*smoothstep(0., 1.35, t));
    let grain = fract(52.982 * fract(dot(pixel, vec2f(.06711056, .00583715))));
    let srgb = rgb + (grain - .5) * (.009 + .027 * min(1., light.r));
    let a = clip_alpha(pixel, u.clip, u.fade);
    return vec4f(select(decode(srgb), srgb, u.shape.w > .5) * a, a);
}
