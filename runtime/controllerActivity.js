'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

// A stick has to be pushed this far (of 32767) to count, so a drifting stick at rest isn't "activity".
const STICK_THRESHOLD = 12000;
const JS_EVENT_BUTTON = 0x01, JS_EVENT_AXIS = 0x02, JS_EVENT_INIT = 0x80;

// Linux: the kernel joystick devices (/dev/input/js*) are readable by the signed-in user on
// desktop distros. Each open gets its own event queue, so reading never takes input from the game.
class LinuxControllers {
    constructor({ inputDir = '/dev/input', now = Date.now } = {}) {
        this.inputDir = inputDir;
        this.now = now;
        this.devices = new Map();
        this.lastAt = 0;
    }

    open() {
        let names = [];
        try { names = fs.readdirSync(this.inputDir).filter(name => /^js\d+$/.test(name)); } catch (_) { return; }
        for (const name of names) {
            const file = path.join(this.inputDir, name);
            if (this.devices.has(file)) continue;
            try { this.devices.set(file, fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)); }
            catch (_) { this.devices.set(file, null); /* Not readable here; keyboard/mouse idle still applies. */ }
        }
    }

    poll() {
        this.open();
        const buffer = Buffer.alloc(8 * 64);
        for (const [file, fd] of this.devices) {
            if (fd === null) continue;
            for (;;) {
                let count;
                try { count = fs.readSync(fd, buffer, 0, buffer.length, null); }
                catch (error) {
                    if (error.code !== 'EAGAIN') { try { fs.closeSync(fd); } catch (_) {} this.devices.delete(file); }
                    break;
                }
                if (!count) break;
                for (let offset = 0; offset + 8 <= count; offset += 8) {
                    const value = buffer.readInt16LE(offset + 4), type = buffer[offset + 6];
                    if (type & JS_EVENT_INIT) continue;
                    if (type & JS_EVENT_BUTTON && value !== 0 || type & JS_EVENT_AXIS && Math.abs(value) >= STICK_THRESHOLD) this.lastAt = this.now();
                }
                if (count < buffer.length) break;
            }
        }
    }

    close() {
        for (const fd of this.devices.values()) if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
        this.devices.clear();
    }
}

// Windows: system idle time (GetLastInputInfo) ignores controllers, so a small PowerShell helper watches
// them while a game runs. It reads them two independent ways, raw input (every kind of pad, also behind
// a full-screen game) and XInput, and prints "active raw" / "active xinput" at most once a second.
// "alive" every ten seconds shows that the helper itself still works.
const CONTROLLER_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Threading; using System.Windows.Forms;
namespace Sail {
public class Pads : NativeWindow {
    [StructLayout(LayoutKind.Sequential)] struct Device { public ushort Page, Usage; public int Flags; public IntPtr Window; }
    [DllImport("xinput1_4.dll")] static extern int XInputGetState(int index, byte[] state);
    [DllImport("user32.dll", SetLastError = true)] static extern bool RegisterRawInputDevices(Device[] devices, int count, int size);
    [DllImport("user32.dll")] static extern int GetRawInputData(IntPtr input, uint command, byte[] data, ref int size, int headerSize);
    [DllImport("user32.dll")] static extern int GetRawInputDeviceInfoW(IntPtr device, uint command, byte[] data, ref int size);
    [DllImport("hid.dll")] static extern int HidP_GetCaps(byte[] preparsed, byte[] caps);
    [DllImport("hid.dll")] static extern int HidP_GetValueCaps(int type, byte[] caps, ref ushort count, byte[] preparsed);
    [DllImport("hid.dll")] static extern int HidP_GetUsages(int type, ushort page, ushort link, ushort[] usages, ref int count, byte[] preparsed, byte[] report, int length);
    [DllImport("hid.dll")] static extern int HidP_GetUsageValue(int type, ushort page, ushort link, ushort usage, out uint value, byte[] preparsed, byte[] report, int length);
    const int Success = 0x00110000;
    class Axis { public ushort Page, Link, Usage; public int Bits; public bool Signed; public double Range, Rest = double.NaN; }
    class Pad { public byte[] Preparsed; public List<Axis> Axes = new List<Axis>(); public string Buttons; }
    readonly Dictionary<IntPtr, Pad> pads = new Dictionary<IntPtr, Pad>();
    static volatile bool raw, xinput;

    public Pads() {
        CreateHandle(new CreateParams { Parent = new IntPtr(-3) });
        var list = new List<Device>();
        foreach (ushort usage in new ushort[] { 4, 5, 8 }) list.Add(new Device { Page = 1, Usage = usage, Flags = 0x100, Window = Handle });
        RegisterRawInputDevices(list.ToArray(), list.Count, Marshal.SizeOf(typeof(Device)));
    }
    static Pad Open(IntPtr device) {
        var pad = new Pad(); int size = 0;
        GetRawInputDeviceInfoW(device, 0x20000005, null, ref size);
        if (size <= 0) return pad;
        var preparsed = new byte[size]; var caps = new byte[64];
        if (GetRawInputDeviceInfoW(device, 0x20000005, preparsed, ref size) <= 0 || HidP_GetCaps(preparsed, caps) != Success) return pad;
        ushort count = BitConverter.ToUInt16(caps, 48); var values = new byte[72 * Math.Max((int)count, 1)];
        if (count > 0 && HidP_GetValueCaps(0, values, ref count, preparsed) == Success) for (int i = 0; i < count; i++) {
            int at = i * 72; ushort page = BitConverter.ToUInt16(values, at), usage = BitConverter.ToUInt16(values, at + 56);
            if (!(page == 1 && usage >= 0x30 && usage <= 0x39 || page == 2)) continue;
            int bits = BitConverter.ToUInt16(values, at + 18), min = BitConverter.ToInt32(values, at + 40), max = BitConverter.ToInt32(values, at + 44);
            pad.Axes.Add(new Axis { Page = page, Usage = usage, Link = BitConverter.ToUInt16(values, at + 6), Bits = bits, Signed = min < 0 && max > min,
                Range = max > min ? (double)max - min : Math.Pow(2, bits) - 1 });
        }
        pad.Preparsed = preparsed; return pad;
    }
    // Pads such as the DualSense report all the time, so only a real change counts: a button, or an axis by a fifth of its way.
    static bool Changed(Pad pad, byte[] report) {
        bool changed = false; int count = 128; var usages = new ushort[128];
        if (HidP_GetUsages(0, 9, 0, usages, ref count, pad.Preparsed, report, report.Length) == Success) {
            var down = string.Join(",", new List<ushort>(usages).GetRange(0, count));
            if (pad.Buttons != null && pad.Buttons != down) changed = true;
            pad.Buttons = down;
        }
        foreach (var axis in pad.Axes) {
            uint raw; if (HidP_GetUsageValue(0, axis.Page, axis.Link, axis.Usage, out raw, pad.Preparsed, report, report.Length) != Success) continue;
            double value = axis.Signed && axis.Bits < 32 && (raw >> (axis.Bits - 1) & 1) == 1 ? (double)raw - Math.Pow(2, axis.Bits) : axis.Signed ? (double)(int)raw : (double)raw;
            if (double.IsNaN(axis.Rest)) axis.Rest = value;
            else if (Math.Abs(value - axis.Rest) >= (axis.Usage == 0x39 ? 1 : axis.Range / 5)) { axis.Rest = value; changed = true; }
        }
        return changed;
    }
    protected override void WndProc(ref Message message) {
        if (message.Msg == 0xFF && !raw) try {
            int header = 8 + 2 * IntPtr.Size, size = 0;
            GetRawInputData(message.LParam, 0x10000003, null, ref size, header);
            var data = new byte[size];
            if (size > header + 8 && GetRawInputData(message.LParam, 0x10000003, data, ref size, header) == size && BitConverter.ToInt32(data, 0) == 2) {
                var device = new IntPtr(IntPtr.Size == 8 ? BitConverter.ToInt64(data, 8) : BitConverter.ToInt32(data, 8));
                Pad pad; if (!pads.TryGetValue(device, out pad)) pads[device] = pad = Open(device);
                int length = BitConverter.ToInt32(data, header), reports = BitConverter.ToInt32(data, header + 4);
                for (int i = 0; pad.Preparsed != null && i < reports; i++) {
                    var report = new byte[length]; Buffer.BlockCopy(data, header + 8 + i * length, report, 0, length);
                    if (Changed(pad, report)) raw = true;
                }
            }
        } catch (Exception) { }
        base.WndProc(ref message);
    }
    // On its own thread, so a slow or stuck XInput cannot hold up raw input.
    static void PollXInput() {
        var state = new byte[16];
        while (true) {
            for (int i = 0; i < 4; i++) {
                if (XInputGetState(i, state) != 0) continue;
                bool used = BitConverter.ToUInt16(state, 4) != 0 || state[6] > 30 || state[7] > 30;
                for (int at = 8; at < 16; at += 2) used |= Math.Abs((int)BitConverter.ToInt16(state, at)) >= ${STICK_THRESHOLD};
                if (used) xinput = true;
            }
            Thread.Sleep(500);
        }
    }
    static int ticks;
    static void Say(string line) { Console.Out.WriteLine(line); Console.Out.Flush(); }
    static void Report() {
        try {
            if (ticks++ % 10 == 0) Say("alive");
            if (raw) { raw = false; Say("active raw"); }
            if (xinput) { xinput = false; Say("active xinput"); }
        } catch (Exception) { Environment.Exit(0); }
    }
    public static void Run() {
        var window = new Pads(); var timer = new System.Windows.Forms.Timer { Interval = 1000 };
        new Thread(PollXInput) { IsBackground = true }.Start();
        timer.Tick += delegate { Report(); };
        timer.Start(); Application.Run(); GC.KeepAlive(window);
    }
}
}
'@
[Sail.Pads]::Run()`;

const SILENT_MS = 60000, RETRY_MS = 60000;

class WindowsControllers {
    constructor({ now = Date.now, spawnProcess = spawn } = {}) {
        this.now = now;
        this.spawnProcess = spawnProcess;
        this.child = null;
        this.lastAt = 0;
        this.heardAt = 0;
        this.retryAt = 0;
        this.starts = 0;
        this.seen = { raw: 0, xinput: 0 };
    }

    // A helper that stopped or went silent is started again, but not more than once a minute.
    open() {
        if (this.child && this.now() - this.heardAt > SILENT_MS) { console.error('Controller helper went silent; starting it again.'); this.stop(); }
        if (this.child || this.now() < this.retryAt) return;
        const encoded = Buffer.from(CONTROLLER_SCRIPT, 'utf16le').toString('base64');
        const child = this.spawnProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
            { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        this.child = child;
        this.starts++;
        this.heardAt = this.now();
        this.retryAt = this.now() + RETRY_MS;
        child.stdout.on('data', data => {
            if (this.child !== child) return;
            this.heardAt = this.now();
            for (const [, source] of String(data).matchAll(/active (raw|xinput)/g)) { this.seen[source]++; this.lastAt = this.now(); }
        });
        const gone = reason => { if (this.child === child) { this.child = null; console.error('Controller helper stopped:', reason); } };
        child.on('error', error => gone(error.message));
        child.on('exit', code => gone(`exit code ${code}`));
    }

    poll() { this.open(); }

    stop() {
        const child = this.child;
        this.child = null;
        if (child) { try { child.kill(); } catch (_) {} }
    }

    close() { this.stop(); this.retryAt = 0; this.starts = 0; this.seen = { raw: 0, xinput: 0 }; }

    status() { return { starts: this.starts, running: !!this.child, ...this.seen }; }
}

function createControllerActivity(platform = process.platform, options = {}) {
    const source = platform === 'linux' ? new LinuxControllers(options) : platform === 'win32' ? new WindowsControllers(options) : null;
    if (!source) return null;
    return {
        poll: () => source.poll(),
        lastActivityAt: () => source.lastAt,
        status: () => source.status ? source.status() : null,
        // Devices are only open (and PowerShell only runs) while a game is running.
        setActive: active => { if (!active) source.close(); }
    };
}

module.exports = { createControllerActivity, LinuxControllers, WindowsControllers, CONTROLLER_SCRIPT };
