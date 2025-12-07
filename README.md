# ARDOR / Clevo Keyboard Backlight on Linux

This repository contains notes and a GNOME Shell extension for controlling the RGB keyboard backlight on an **ARDOR GAMING** laptop (Clevo-based) under Linux.

**FULLY VIBE-CODED 😲**

Tested on:

- Laptop: ARDOR GAMING V1x0PNPx
- OS: Ubuntu 24.04 (GNOME Shell 46)
- Kernel: 6.14.0-36-generic

---

## 1. Enabling keyboard backlight support (kernel module)

On this machine the keyboard backlight is handled by the **tuxedo-keyboard** / **clevo-keyboard** driver.

### 1.1. Install build dependencies

```bash
sudo apt update
sudo apt install git dkms build-essential linux-headers-$(uname -r)
````

### 1.2. Clone and install the driver

```bash
git clone https://github.com/wessel-novacustom/clevo-keyboard.git
cd clevo-keyboard
sudo ./kb.sh
```

This script:

* builds and installs `tuxedo-keyboard` via DKMS
* loads the module

After installation, you should see something like:

```bash
ls /sys/devices/platform/tuxedo_keyboard/leds
# -> rgb:kbd_backlight
```

and:

```bash
ls /sys/devices/platform/tuxedo_keyboard/leds/rgb:kbd_backlight
# brightness  max_brightness  multi_intensity  ...
```

Where:

* `brightness` – overall keyboard backlight brightness
* `max_brightness` – maximum brightness value
* `multi_intensity` – space-separated RGB values: `R G B` (0–255 each)


### 1.3. Secure Boot: signing the driver with a MOK key

If Secure Boot is enabled, the kernel will reject unsigned DKMS modules with:

```

modprobe: ERROR: could not insert 'tuxedo_keyboard': Key was rejected by service

````

To load the Clevo keyboard driver under Secure Boot, you must sign it with your own Machine Owner Key (MOK) and enroll that key into the system firmware.

This is the exact process used for this laptop:

#### 1. Generate a new MOK key pair

```bash
openssl req -new -x509 -newkey rsa:2048 -keyout MOK.priv -out MOK.der \
    -nodes -days 36500 -subj "/CN=ClevoKeyboard/"

openssl x509 -in MOK.pem -outform DER -out MOK.der
````

* `MOK.priv` — private key
* `MOK.der` — public certificate (DER format)

#### 2. Enroll the MOK key into the system

```bash
sudo mokutil --import MOK.der
```

You will be prompted to create a temporary password.

Reboot → the **MOK Manager** screen will appear → choose:

```
Enroll MOK → Continue → Yes → enter the password → Reboot
```

After reboot, the key is trusted by Secure Boot.

#### 3. Find the compiled DKMS module

After running `kb.sh`, the module is typically located here:

```
/lib/modules/$(uname -r)/updates/dkms/tuxedo_keyboard.ko
```

Confirm with:

```bash
find /lib/modules/$(uname -r) -name "tuxedo_keyboard.ko"
```

#### 4. Sign the module

Run:

```bash
sudo /usr/src/linux-headers-$(uname -r)/scripts/sign-file sha256 \
    MOK.priv MOK.der \
    /lib/modules/$(uname -r)/updates/dkms/tuxedo_keyboard.ko

for m in clevo_acpi clevo_wmi; do
    MODPATH=$(modinfo -n "$m")
    sudo /usr/src/linux-headers-$(uname -r)/scripts/sign-file \
        sha256 ~/MOK.priv ~/MOK.der "$MODPATH"
done

```

#### 5. Update module signatures cache

```bash
sudo depmod -a
```

#### 6. Load the driver

```bash
sudo modprobe clevo_acpi
sudo modprobe clevo_wmi
sudo modprobe tuxedo_keyboard
```

If the signature is correct, Secure Boot will accept it and the module will load normally.

You can verify the signature using:

```bash
modinfo tuxedo_keyboard | grep signer
```


### 1.4. Allow user-space apps to change brightness/colors (udev rule)

By default, only `root` can write to these files. To let a normal user (and GNOME Shell) control them, create a udev rule:

```bash
sudo tee /etc/udev/rules.d/99-clevo-rgb.rules << 'EOF'
SUBSYSTEM=="leds", KERNEL=="rgb:kbd_backlight", ACTION=="add", \
  RUN+="/bin/chmod 0666 /sys/class/leds/%k/brightness /sys/class/leds/%k/multi_intensity"
EOF
```

Reload and trigger udev:

```bash
sudo udevadm control --reload-rules
sudo udevadm trigger /sys/class/leds/rgb:kbd_backlight
```

Check permissions:

```bash
ls -l /sys/class/leds/rgb:kbd_backlight
# brightness and multi_intensity should be rw for everyone (mode 0666)
```

At this point you can manually test:

```bash
echo 255 | tee /sys/class/leds/rgb:kbd_backlight/brightness
echo "255 0 0" | tee /sys/class/leds/rgb:kbd_backlight/multi_intensity
```

---

## 2. GNOME Shell extension: `clevo-rgb@asphodel`

This repo also contains a small GNOME Shell extension that provides a panel icon and menu to control the keyboard backlight.

### 2.1. Installation

Copy the extension into your local GNOME extensions directory:

```bash
mkdir -p ~/.local/share/gnome-shell/extensions
cp -R clevo-rgb@asphodel ~/.local/share/gnome-shell/extensions/
```

Make sure the folder name and `uuid` in `metadata.json` match:

```text
~/.local/share/gnome-shell/extensions/clevo-rgb@asphodel/
  ├─ extension.js
  ├─ metadata.json
  └─ stylesheet.css (optional)
```

Then enable it:

```bash
gnome-extensions enable clevo-rgb@asphodel
```

If needed, restart the GNOME session (log out and log back in).

You should see a **keyboard icon** in the top panel.

### 2.2. Features

Clicking the icon opens a menu with:

* **Brightness slider**
  Controls `/sys/devices/platform/tuxedo_keyboard/leds/rgb:kbd_backlight/brightness`.

* **RGB sliders (Red / Green / Blue)**
  Per-channel control of backlight color via `multi_intensity`.

* **Color preview box**
  Shows the resulting color in real time.

* **Color presets**
  Quick buttons for common colors: Red, Green, Blue, White, Yellow, Cyan, Purple.

* **Breathing effects**

  * `Breathing – slow / medium / fast`
    Animated brightness with a custom ease-in / fast-fall curve
    (brightness rises slowly at first, then accelerates and drops quickly).

* **Random color mode**

  * Checkbox: **“Random color each cycle”**
  * When enabled, each breathing cycle picks a new random color that is significantly different from the previous one (random hue in HSV, converted to RGB, with distance maximized between candidates).

The extension talks directly to the sysfs LED interface:

* reads/writes `brightness` and `multi_intensity`
* assumes the device path:
  `/sys/devices/platform/tuxedo_keyboard/leds/rgb:kbd_backlight`

If your hardware uses a different LED name, adjust the `BASE` constant at the top of `extension.js`.

---

## 3. Notes

* This is a personal project for ARDOR / Clevo hardware; behavior on other laptops is not guaranteed.
* You need GNOME Shell with GJS and the `gnome-extensions` tool installed.
* Use at your own risk: you are writing directly to sysfs LED controls and loading third-party kernel modules.
