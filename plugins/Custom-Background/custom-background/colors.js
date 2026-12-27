'use strict';

// Colors taken from a picture and put into a theme. Everything here works on plain numbers, without the page.
//
// A theme color keeps how bright it is and only its hue and strength move towards the picture, so text stays as
// readable as the theme made it, in dark and in light themes. Hues are compared in OKLab, where equal steps look equal.

const toLinear = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const toByte = v => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)));
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function oklab(r, g, b) {
    r = toLinear(r); g = toLinear(g); b = toLinear(b);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
function linearRgb(L, a, b) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
}
const brightness = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const luminance = ([r, g, b]) => brightness(toLinear(r), toLinear(g), toLinear(b));

// The color with this hue (as an a/b direction) and exactly this brightness. When a screen cannot show it that
// strong, it gets less colorful, never brighter or darker.
function colorAt(target, a, b) {
    for (let scale = 1; ; scale -= 0.05) {
        const x = Math.max(0, scale) * a, y = Math.max(0, scale) * b;
        let low = 0, high = 1;
        for (let i = 0; i < 18; i++) {
            const middle = (low + high) / 2;
            const [r, g, bl] = linearRgb(middle, x, y).map(v => clamp(v, 0, 1));
            if (brightness(r, g, bl) < target) low = middle; else high = middle;
        }
        const rgb = linearRgb((low + high) / 2, x, y);
        if (scale <= 0 || rgb.every(v => v >= -0.002 && v <= 1.002)) return rgb.map(toByte);
    }
}

// Reads the colors out of RGBA pixels: `accent`, the color that stands out, and `base`, the one there is most of.
// Each is [a, b] in OKLab, or null when the picture has none (black and white, or almost).
const BINS = 36;
function readPalette(pixels) {
    const bins = Array.from({ length: BINS }, () => ({ stands: 0, sa: 0, sb: 0, most: 0, ma: 0, mb: 0 }));
    let count = 0, vivid = 0, colored = 0;
    for (let i = 0; i + 3 < pixels.length; i += 4) {
        if (pixels[i + 3] < 128) continue;
        count++;
        const [L, a, b] = oklab(pixels[i], pixels[i + 1], pixels[i + 2]);
        const chroma = Math.hypot(a, b);
        if (chroma < 0.02) continue;
        colored++;
        const bin = bins[Math.floor(((Math.atan2(b, a) / (2 * Math.PI) + 1) % 1) * BINS) % BINS];
        bin.most += chroma; bin.ma += a * chroma; bin.mb += b * chroma;
        // Something bright and colorful stands out even when it is small; very dark and very pale spots do not.
        if (chroma < 0.05 || L < 0.25 || L > 0.95) continue;
        vivid++;
        const stands = chroma ** 3 * (1.1 - Math.abs(L - 0.65)) ** 2;
        bin.stands += stands; bin.sa += a * stands; bin.sb += b * stands;
    }
    if (!count) return { accent: null, base: null };
    // The strongest hue counting its neighbours, so one color spread over two bins does not lose from a smaller one.
    const pick = (weight, a, b) => {
        let best = 0, at = -1;
        const near = i => [bins[(i + BINS - 1) % BINS], bins[i], bins[(i + 1) % BINS]];
        bins.forEach((_, i) => { const sum = near(i).reduce((total, bin) => total + bin[weight], 0); if (sum > best) { best = sum; at = i; } });
        return at < 0 ? null : [near(at).reduce((total, bin) => total + bin[a], 0) / best, near(at).reduce((total, bin) => total + bin[b], 0) / best];
    };
    return { accent: vivid / count >= 0.004 ? pick('stands', 'sa', 'sb') : null, base: colored / count >= 0.05 ? pick('most', 'ma', 'mb') : null };
}

// Moves one palette part of the way to another, so a video changes the colors gently. A color that is missing on
// one side is taken as it is.
function blend(from, to, part) {
    const mix = (a, b) => !a ? b : !b ? a : [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part];
    return { accent: mix(from.accent, to.accent), base: mix(from.base, to.base) };
}

// "rgb(1, 2, 3)", "rgba(1, 2, 3, .5)" and "color(srgb 0.1 0.2 0.3 / 0.5)", as the browser writes them.
function parseColor(text) {
    const srgb = /^color\(srgb ([\d.e+-]+) ([\d.e+-]+) ([\d.e+-]+)(?: \/ ([\d.e+-]+))?\)$/.exec(text || '');
    if (srgb) return [...[1, 2, 3].map(i => clamp(Number(srgb[i]) * 255, 0, 255)), srgb[4] === undefined ? 1 : Number(srgb[4])];
    const rgb = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(text || '');
    return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])] : null;
}
const write = ([r, g, b], alpha) => alpha >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${+alpha.toFixed(3)})`;

// How colorful each kind of theme color may get. Text only gets a hint.
const MOST = { surface: 0.05, line: 0.06, text: 0.018 };

// The new value for one theme color ([r, g, b, alpha]), or '' to leave it as it is.
function adapt(color, kind, palette, strength = 1) {
    if (!color) return '';
    const own = luminance(color);
    if (kind === 'accent') {
        if (!palette.accent) return '';
        const [a, b] = palette.accent;
        const chroma = Math.hypot(a, b);
        if (chroma < 0.02) return '';
        const scale = clamp(chroma * 1.15, 0.11, 0.22) / chroma;
        // Yellow turns to mud when it is as dark as a purple or blue accent, so it may be somewhat lighter.
        const hue = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
        const lift = hue > 65 && hue < 125 && own < 0.3 ? 1.35 : 1;
        return write(colorAt(clamp(own * lift, 0.12, 0.75), a * scale, b * scale), color[3]);
    }
    if (!palette.base) return '';
    const [, a, b] = oklab(color[0], color[1], color[2]);
    const chroma = Math.hypot(...palette.base);
    const scale = Math.min(chroma, 0.12) / 0.12 * MOST[kind] / (chroma || 1);
    return write(colorAt(own, a + (palette.base[0] * scale - a) * strength, b + (palette.base[1] * scale - b) * strength), color[3]);
}

// The theme's own colors and those of Library Layouts, by what they are used for.
const TOKENS = {
    accent: ['--accent', '--accent-hover', '--accent2', '--sl-accent', '--sl-accent-2', '--sl-accent-dark'],
    surface: ['--bg-color', '--card-bg', '--glass-card-bg', '--sl-top', '--sl-list', '--sl-bg', '--sl-surface', '--sl-surface-strong', '--sl-menu-bg', '--sl-menu-hover', '--sl-field', '--sl-art', '--sl-letter', '--sl-sel'],
    line: ['--border-color', '--glass-border', '--sl-line', '--sl-menu-line', '--sl-menu-border'],
    text: ['--text-color', '--sl-text', '--sl-text-bright', '--sl-muted', '--sl-faint']
};

module.exports = { readPalette, blend, parseColor, adapt, luminance, oklab, TOKENS };
