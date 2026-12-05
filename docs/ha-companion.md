# ODL Designer for Home Assistant (companion integration)

`odl_designer` is a small Home Assistant custom integration that adds this
designer as a sidebar panel ("ODL Designer") and sends what you draw to your
OpenDisplay displays. It is a **companion** to the OpenDisplay custom
integration ([OpenDisplay/Home_Assistant_Integration](https://github.com/OpenDisplay/Home_Assistant_Integration),
called "stock" below): it installs **beside** stock, does not modify it, and
is not an official OpenDisplay product.

Design record: [ADR-019](adr/ADR-019-ha-companion-integration.md). Packaging
for the Marketplace (HACS) and the catalog: [`marketplace.md`](marketplace.md);
the release zip: [`releasing.md`](releasing.md#home-assistant-integration-zip).

## Requirements

- Home Assistant **2026.11.0** or newer (tested on 2026.11.0 and 2026.12.0).
- The **custom** OpenDisplay integration, version **4.0.0** or newer, with at
  least one display set up.

Home Assistant also ships a *built-in* integration called OpenDisplay. That
one sends pre-rendered images only and has no `drawcustom` action; the
companion cannot use it. If only the built-in one is present, adding ODL
Designer stops with "only the built-in Home Assistant OpenDisplay integration
is installed" and a repair issue points here.

## Install

### From the Marketplace (Home Assistant 2026.11+)

ODL Designer is not in the Marketplace catalog yet; add this repository as
a **custom repository**. Every GitHub release carries the installable
integration as `odl_designer.zip`, and the Marketplace installs that file.

1. **Settings → Marketplace**. Adding a custom repository needs a GitHub
   connection; if you have none, the Marketplace asks you to connect GitHub
   first (it only reads public information).
2. Open the **⋮** menu → **Custom repositories**, and add
   `https://github.com/schlomo/odl-drawcustom-designer` with type
   **Integration**. Or follow
   [this My Home Assistant link](https://my.home-assistant.io/redirect/hacs_repository/?owner=schlomo&repository=odl-drawcustom-designer&category=integration),
   which offers to add it.
3. Open **ODL Designer** in the Marketplace and **Install** (the latest
   version is preselected). Confirm the "install at your own risk" warning.
4. Restart Home Assistant when the Marketplace asks for it.
5. **Settings → Devices & services → Add integration → ODL Designer**.
   There is nothing to configure. The "ODL Designer" panel appears in the
   sidebar for every logged-in user.

Older Home Assistant releases are not supported (`hacs.json` declares
2026.11.0; the Marketplace refuses older ones). HACS 2.x on such a release
reads the same `hacs.json` and zip, but is not tested.

The repository's default branch is not installable: it is the source
without the built panel (the Marketplace hides it, and asking for it fails
"file not downloaded").

### Updates

**Every merge to this repository is a release, and every release is offered
as an update** under **Settings → Updates** — including releases that only
changed documentation or the build. The release notes say what changed;
skip a version on its update entity if it does not concern you. After
updating, restart when asked and reload the panel page. To go back, use
**⋮ → Install another version** on ODL Designer in the Marketplace (the last
30 releases are listed); restoring a backup is the safer way.

Not every listed version is installable: this repository released the
designer long before it shipped this integration. **The first installable
version is the first release after the integration shipped** (its release
notes say so); older entries in the list are designer-only releases, and
picking one fails with "Version … is missing the hacs.json file required
for installation".

### Uninstall

1. **Settings → Devices & services → ODL Designer → ⋮ → Delete** (removes
   the entry and the panel).
2. In the Marketplace, open ODL Designer → **⋮ → Uninstall**, then restart.
   Optionally remove the custom repository (**⋮ → Custom repositories**).

Stock OpenDisplay, its devices and entities are not affected. Designs kept
in the browser stay in that browser's storage until you clear it.

### Manually

Download `odl_designer.zip` from a
[release](https://github.com/schlomo/odl-drawcustom-designer/releases) and
unzip it into `<config>/custom_components/odl_designer/` (the zip holds the
integration's files at its root, `manifest.json` among them). Check it with
`shasum -a 256 -c odl_designer.zip.sha256` first. Restart, then add the
integration as above. To remove, delete the integration entry, then that
directory.

### From source

```bash
git clone https://github.com/schlomo/odl-drawcustom-designer
cd odl-drawcustom-designer
npm ci
npm run build:ha
# copy the assembled integration into your HA config directory
cp -R dist-ha/custom_components/odl_designer /path/to/config/custom_components/
```

Copy `dist-ha/custom_components/odl_designer`, **not** the source directory
`custom_components/odl_designer`: only the assembled directory contains the
panel frontend. Setting up from the bare source fails with "… has no
assembled panel". (`npm run build:ha` also writes `dist-ha/odl_designer.zip`,
the same zip a release attaches, versioned `0.0.0` for a local build.)

## Using it

- **Display** picker: lists every OpenDisplay display whose config entry is
  loaded, and follows changes live: a display set up, reconfigured or
  unloaded while the panel is open appears, updates or disappears without a
  reload. Until the first list arrives the panel says it is waiting for
  it; a display that cannot be described (for example an unknown colour
  scheme) is left out and named in a visible error, the others stay
  usable. Picking one locks size and colours to that display; rotation stays
  your choice. **Virtual display** is a free canvas.
- **Display preview** renders the payload in Home Assistant, the same way
  the send will (dither, palette), and shows it upright, as you designed it.
  For the Virtual display it uses the colour mode you picked (black/white,
  red, yellow, four or six colours); RGB has no e-paper palette and is
  refused.
- **Send to display** calls `opendisplay.drawcustom` for the picked display.
  Templates (`{{ … }}`) are rendered by Home Assistant with live states first.
- **Copy action YAML** copies the equivalent action call, for automations and
  scripts. Copying needs a secure context (HTTPS or `localhost`); on plain
  HTTP the button is disabled and its tooltip says why.
- **Load Demo** loads a demo that uses only entities every install has.
- **Your work is kept** in this browser while you use other sidebar pages,
  reload, or close the tab: the design and the shared variables (states
  are Home Assistant's own, never simulated) (browser storage `odl-drawcustom-designer-mount-home-assistant-panel`,
  separate from the standalone designer's). The picked display is not kept:
  with exactly one display it is picked again by itself, with several pick
  it again after a reload or after visiting another sidebar page. Another
  browser or device starts empty.
  If the browser cannot keep it, the panel says so instead of losing it
  quietly: "This browser does not keep the designer's work" (no IndexedDB,
  e.g. some private windows), "Your saved work could not be loaded" (the
  stored work is left untouched and nothing is written over it), or "Your
  work is not being saved in this browser" (a write failed; editing goes on
  and the notice clears once a write succeeds). Leaving or reloading the
  page asks for confirmation while an edit is not yet stored — for a
  moment after each change, or for good while the browser does not keep
  the work. Hiding the tab stores a waiting edit at once.
- When Home Assistant hides its sidebar (phone-width layout, or the sidebar
  set to "always hidden"), the panel's top bar has the menu button that
  opens it.

## Images and fonts

- `/local/<file>` in a `dlimg` URL means `<config>/www/<file>`, as in the HA
  frontend. The companion expands it to that path for preview **and** in the
  action it sends, because the send path reads files, not URLs.
- Any file the preview reads must be in an allowed directory
  (`allowlist_external_dirs`, `<config>/www` is allowed by default), any URL
  must be in `allowlist_external_urls`, both in `configuration.yaml`.
  Otherwise the preview says which source is not allowed. Symlinks are
  followed first: a link pointing outside the allowed directories is refused.
- **Non-administrators** may use files in `/local/` (`<config>/www`), the
  media folders and the font folders only — what Home Assistant already shows
  every user. Other allowlisted directories and every URL are for
  administrators; a non-admin gets "… is not available to non-administrator
  users", the same answer whether the file exists or not. (Policy pending
  maintainer confirmation, ADR-019.)
- A `plot` shows only entities you may read (the same rule as Home
  Assistant's history panel); another entity is an error naming it. A plot's
  `duration` is limited to 31 days.
- **Images are bounded** in the preview: an image decoding to more than
  25,000,000 pixels (e.g. 5000×5000) is refused with its size, before it is
  decoded. A file or `data:` image whose size cannot be read is refused
  too, never decoded. URL images (administrators only) are bounded by the
  renderer's 32 MB download cap and Pillow's own decompression-bomb limit
  (about 179 million pixels), not by this bound.
- Fonts are found by name in `<config>/www/fonts`, `<config>/media/fonts` and
  `/media/fonts` — the folders stock's `drawcustom` searches — or by an
  absolute path inside an allowed directory; a name found in none of them
  uses the renderer's built-in font of that name (`ppb`, `rbm`, with or
  without `.ttf`). Any other name found nowhere fails the preview with "font
  … not found", as it fails stock's send. Fonts in those three
  folders are readable by **every** user, administrator or not, also when the
  folder is a symlink (the link is resolved first, and only for fonts: an
  image reached through a symlinked font folder is still refused).
- Uploading images or fonts in the designer's Content tab is turned off:
  files must be on the Home Assistant host, where the send path reads them.

## How it reads your displays

Stock has no public API for "which displays exist and what can they show".
The companion reads the device description that stock itself caches in each
of its config entries (`cached_state` → `config`), parsed with the same
library stock uses. Only config entries that are **loaded** count.

All of this lives in one module (`custom_components/odl_designer/stock.py`)
and is tested against the real stock release this repository pins. If a
future stock release changes that private layout, the display list fails
with an error naming the config entry and the missing part — it does not
guess. Sending is unaffected, since it uses stock's public action.

## Limits

- Display discovery depends on stock's private cache layout (above).
- The preview is deliberately stricter than stock 4.0.0's send, which
  reads any file or URL the payload names. So a payload can send but not
  preview when it uses:
  - a file outside `allowlist_external_dirs` or a URL outside
    `allowlist_external_urls` (administrators too);
  - as a non-administrator, a source outside `/local/`, the media folders
    and the font folders;
  - a `plot` of an entity your user may not read, or a `duration` over 31
    days;
  - an image over 25,000,000 pixels.
  Fonts are the exception: whatever stock finds in its font folders, the
  preview finds too, for every user.
- The preview shows the design upright, so it cannot tell a display
  mounted at 90° from one at 270°; check the real display after a send.
- With several displays, the picked display is not restored after a reload
  or sidebar navigation: the designer's embed surface has no way for the
  panel to re-select one.
- Work is kept per browser, not per Home Assistant user or device. Tabs of
  the same browser share it: with the panel open in two tabs, the last edit
  in either one is what a reload brings back.
- Only `drawcustom` sends are supported; the built-in `upload_image` is not.

## Migrating from the designer fork

If you used the fork `schlomo/OD_Home_Assistant_Integration` (which bundled
the designer into its own `opendisplay` integration):

1. **Remove the fork**: in HACS remove the custom repository (or delete
   `config/custom_components/opendisplay`). Do **not** delete the
   OpenDisplay config entries or devices.
2. **Install stock** OpenDisplay (HACS: OpenDisplay, version 4.0.0 or newer)
   and restart. It uses the same `opendisplay` domain, so your existing
   config entries, devices and automations are picked up unchanged.
3. **Install the companion** ([Install](#install)), restart, add **ODL Designer**.

The fork's own designer panel disappears with step 1; the companion's
"ODL Designer" panel replaces it. Designs the fork's panel kept in the
browser do not carry over — copy the YAML out of the fork's panel first if
you need it.

If the fork is still installed, adding ODL Designer stops with "ODL Designer
found the designer fork instead of OpenDisplay" and a repair issue links
here.

## Troubleshooting

| Symptom | Cause |
|---------|-------|
| "ODL Designer needs the OpenDisplay custom integration: …" | Stock missing, built-in only, or older than 4.0.0. |
| "Home Assistant could not install them … Restart Home Assistant once it is online" (repair issue "ODL Designer is waiting for the OpenDisplay libraries") | Stock's libraries could not be installed, usually because Home Assistant was offline while starting. Home Assistant does not retry a failed install until it restarts: restart it once it is online. |
| "This browser does not keep the designer's work" / "Your saved work could not be loaded" / "Your work is not being saved in this browser" | See "Your work is kept" above. |
| "ODL Designer found the designer fork instead of OpenDisplay" | The fork is installed; follow "Migrating from the designer fork". |
| "… is not available to non-administrator users" | The source is outside `/local/`, media and font folders; move it there or ask an administrator. |
| Preview: "plot: you may not read the history of …" | Your user may not read that entity. |
| Display list empty | No stock config entry is loaded (device asleep and never cached, or entry disabled). |
| "OpenDisplay entry '…' has no data['cached_state']['config']" | Stock entry exists but has not cached the device's config yet (let stock connect to the device once), or a newer stock release changed its layout (report it). |
| Preview: "font … not found …" | The font is in none of the font folders and is not built in; stock's send would fail on it too. |
| Preview: "… is not allowed" | Add the directory/URL to `allowlist_external_dirs` / `allowlist_external_urls`. |
| Setup fails "… has no assembled panel" | The source tree was copied instead of `dist-ha/…` or the release zip. |
| Marketplace install fails "file not downloaded" | The default branch was picked instead of a release (it is not installable), the release's `odl_designer.zip` was removed (report it; the maintainer re-runs the release job), or GitHub was unreachable or rate-limited the download (retry later; connecting GitHub in the Marketplace raises the limit). |
