import St from 'gi://St';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';

const BASE = '/sys/devices/platform/tuxedo_keyboard/leds/rgb:kbd_backlight';
const BRIGHTNESS = `${BASE}/brightness`;
const MAX_BRIGHTNESS = `${BASE}/max_brightness`;
const MULTI_INTENSITY = `${BASE}/multi_intensity`;


function readFile(path) {
    try {
        const file = Gio.File.new_for_path(path);
        const [ok, bytes] = file.load_contents(null);
        if (!ok)
            return null;
        return new TextDecoder().decode(bytes).trim();
    } catch (e) {
        log(`clevo-rgb read error ${path}: ${e}`);
        return null;
    }
}

function writeFile(path, content) {
    try {
        const file = Gio.File.new_for_path(path);
        file.replace_contents(
            new TextEncoder().encode(String(content) + '\n'),
            null,
            false,
            Gio.FileCreateFlags.NONE,
            null,
        );
    } catch (e) {
        log(`clevo-rgb write error ${path}: ${e}`);
    }
}

function readRGB() {
    const s = readFile(MULTI_INTENSITY) || '255 255 255';
    const parts = s.split(/\s+/).map(x => Number(x));
    if (parts.length !== 3 || parts.some(n => Number.isNaN(n)))
        return [255, 255, 255];
    return parts;
}

function hsvToRgb(h, s, v) {
    const i = Math.floor(h * 6);
    const f = h * 6 - i;
    const p = v * (1 - s);
    const q = v * (1 - f * s);
    const t = v * (1 - (1 - f) * s);

    let r, g, b;
    switch (i % 6) {
    case 0: [r, g, b] = [v, t, p]; break;
    case 1: [r, g, b] = [q, v, p]; break;
    case 2: [r, g, b] = [p, v, t]; break;
    case 3: [r, g, b] = [p, q, v]; break;
    case 4: [r, g, b] = [t, p, v]; break;
    case 5: [r, g, b] = [v, p, q]; break;
    }

    return [
        Math.round(r * 255),
        Math.round(g * 255),
        Math.round(b * 255),
    ];
}


const BrightnessSliderItem = GObject.registerClass(
class BrightnessSliderItem extends PopupMenu.PopupBaseMenuItem {
    _init(maxBright, currentBright, callback) {
        super._init({ activate: false });

        this._max = maxBright;

        const label = new St.Label({
            text: 'Brightness',
        });
        // фиксируем ширину подписи, чтобы все слайдеры были выровнены
        label.set_width(80);
        this.add_child(label);

        const initial = Math.max(0, Math.min(1, currentBright / maxBright));
        this._slider = new Slider.Slider(initial);
        this._slider.x_expand = true;
        this._slider.connect('notify::value', () => {
            const val = Math.round(this._slider.value * this._max);
            callback(val);
        });
        this.add_child(this._slider);
    }
});

const ClevoIndicator = GObject.registerClass(
class ClevoIndicator extends PanelMenu.Button {
    _init() {
        super._init(0.0, 'ClevoRGB');

        this.menu.box.set_style('min-width: 280px;');

        const icon = new St.Icon({
            icon_name: 'input-keyboard-symbolic',
            style_class: 'system-status-icon',
        });
        this.add_child(icon);

        this._previewBox = null;
        this._rgb = { r: 255, g: 255, b: 255 };

        this._effectMode = 'steady';   
        this._blinkTimeoutId = 0;
        this._blinkBaseBrightness = 255;
        this._breathFreqHz = 0.5;
        this._breathStartTime = 0;    

        // для смены цвета по циклам
        this._randomColorPerCycle = false;
        this._lastRandomColor = null;   
        this._prevPhase = 0;            

        this._buildMenu();
    }

    _setPreviewColor(rgb) {
        if (!this._previewBox)
            return;

        const { r, g, b } = rgb;
        this._previewBox.set_style(
            `background-color: rgb(${r}, ${g}, ${b}); ` +
            'border-radius: 4px; ' +
            'border: 1px solid rgba(255,255,255,0.3); ' +
            'min-width: 40px; min-height: 16px;'
        );
    }

    _pickRandomColor() {
        let best = null;
        let bestDist2 = -1;

        const prev = this._lastRandomColor || [this._rgb.r, this._rgb.g, this._rgb.b];

        for (let i = 0; i < 6; i++) {
            const h = Math.random();    
            const s = 0.8 + Math.random() * 0.2;  
            const v = 0.9 + Math.random() * 0.1; 

            const [r, g, b] = hsvToRgb(h, s, v);

            const dr = r - prev[0];
            const dg = g - prev[1];
            const db = b - prev[2];
            const dist2 = dr * dr + dg * dg + db * db;

            if (dist2 > bestDist2) {
                bestDist2 = dist2;
                best = [r, g, b];
            }
        }

        if (!best)
            return;

        this._rgb = { r: best[0], g: best[1], b: best[2] };
        this._lastRandomColor = best;

        writeFile(MULTI_INTENSITY, best.join(' '));
        this._setPreviewColor(this._rgb);
    }

    _stopBreathing() {
        if (this._blinkTimeoutId) {
            GLib.source_remove(this._blinkTimeoutId);
            this._blinkTimeoutId = 0;
        }
        this._effectMode = 'steady';
    }

    _startBreathing(freqHz, modeName) {
        this._stopBreathing();

        this._effectMode = modeName;
        this._breathFreqHz = freqHz;

        const cur = Number(readFile(BRIGHTNESS));
        if (!Number.isNaN(cur) && cur > 0)
            this._blinkBaseBrightness = cur;

        this._breathStartTime = GLib.get_monotonic_time();
        this._prevPhase = 0;

        this._blinkTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            50,
            () => {
                const nowUs = GLib.get_monotonic_time();
                const t = (nowUs - this._breathStartTime) / 1_000_000.0;

                const period = 1.0 / this._breathFreqHz;
                const tInPeriod = t % period;
                const x = tInPeriod / period; 

                if (this._randomColorPerCycle && x < this._prevPhase) {
                    this._pickRandomColor();
                }
                this._prevPhase = x;

                let k;
                if (x < 0.7) {
                    const u = x / 0.7;     
                    k = u * u;              
                } else {
                    const u = (x - 0.7) / 0.3; 
                    k = Math.pow(1 - u, 3);   
                }

                const val = Math.round(this._blinkBaseBrightness * k);
                writeFile(BRIGHTNESS, val);

                return true; 
            },
        );
    }

    _setEffectSteady() {
        this._stopBreathing();
        writeFile(BRIGHTNESS, this._blinkBaseBrightness);
    }

    _buildMenu() {
        this.menu.removeAll();

        const maxBright = Number(readFile(MAX_BRIGHTNESS)) || 255;
        const currentBright = Number(readFile(BRIGHTNESS)) || maxBright;
        const [r0, g0, b0] = readRGB();
        this._rgb = { r: r0, g: g0, b: b0 };
        this._blinkBaseBrightness = currentBright;

        const brightItem = new BrightnessSliderItem(
            maxBright,
            currentBright,
            val => {
                writeFile(BRIGHTNESS, val);
                this._blinkBaseBrightness = val;
            },
        );
        this.menu.addMenuItem(brightItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Color sliders'));

        const previewItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
        });

        const previewLabel = new St.Label({
            text: 'Preview',
            x_expand: true,
        });
        previewItem.add_child(previewLabel);

        this._previewBox = new St.BoxLayout({});
        previewItem.add_child(this._previewBox);
        this.menu.addMenuItem(previewItem);

        this._setPreviewColor(this._rgb);

        const channels = [
            ['Red',   'r'],
            ['Green', 'g'],
            ['Blue',  'b'],
        ];

        for (const [name, key] of channels) {
            const item = new PopupMenu.PopupBaseMenuItem({ activate: false });

            const lbl = new St.Label({ text: name });
            lbl.set_width(80);
            item.add_child(lbl);

            const initialVal = Math.max(0, Math.min(1, this._rgb[key] / 255));
            const slider = new Slider.Slider(initialVal);
            slider.x_expand = true;
            slider.connect('notify::value', () => {
                this._rgb[key] = Math.round(slider.value * 255);
                const out = [this._rgb.r, this._rgb.g, this._rgb.b];
                writeFile(MULTI_INTENSITY, out.join(' '));
                this._setPreviewColor(this._rgb);
            });
            item.add_child(slider);

            this.menu.addMenuItem(item);
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Effects'));

        const randomColorSwitch = new PopupMenu.PopupSwitchMenuItem(
            'Random color each cycle',
            this._randomColorPerCycle,
        );
        randomColorSwitch.connect('toggled', (item, state) => {
            this._randomColorPerCycle = state;
        });
        this.menu.addMenuItem(randomColorSwitch);

        const effects = [
            ['Steady (no effect)', () => this._setEffectSteady()],
            ['Breathing – slow',   () => this._startBreathing(0.3, 'breath-slow')],
            ['Breathing – medium', () => this._startBreathing(0.7, 'breath-med')],
            ['Breathing – fast',   () => this._startBreathing(1.2, 'breath-fast')],
        ];

        for (const [label, handler] of effects) {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', () => handler());
            this.menu.addMenuItem(item);
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Presets'));

        const presets = {
            Red:    [255, 0, 0],
            Green:  [0, 255, 0],
            Blue:   [0, 0, 255],
            White:  [255, 255, 255],
            Yellow: [255, 255, 0],
            Cyan:   [0, 255, 255],
            Purple: [128, 0, 255],
        };

        for (const [name, presetRgb] of Object.entries(presets)) {
            const item = new PopupMenu.PopupMenuItem(name);
            item.connect('activate', () => {
                this._rgb.r = presetRgb[0];
                this._rgb.g = presetRgb[1];
                this._rgb.b = presetRgb[2];
                writeFile(MULTI_INTENSITY, presetRgb.join(' '));
                this._setPreviewColor(this._rgb);
                this._lastRandomColor = [this._rgb.r, this._rgb.g, this._rgb.b];
            });
            this.menu.addMenuItem(item);
        }
    }
});


export default class ClevoRgbExtension extends Extension {
    enable() {
        this._indicator = new ClevoIndicator();
        Main.panel.addToStatusArea('clevo-rgb', this._indicator);
    }

    disable() {
        if (this._indicator) {
            this._indicator._stopBreathing();  
            this._indicator.destroy();
            this._indicator = null;
        }
    }
}
