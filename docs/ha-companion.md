# Visual Designer for OpenDisplay (Home Assistant companion integration)

`odl_designer` is a small Home Assistant custom integration that adds this
designer as a sidebar panel ("Visual Designer") and sends what you draw to your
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
  least one display set up. Every change is tested with **4.3.0**, the
  release the Marketplace installs; see
  [Following stock releases](#following-stock-releases) for 4.0.0 to 4.2.0
  and for releases newer than that.

Home Assistant also ships a *built-in* integration called OpenDisplay. That
one sends pre-rendered images only and has no `drawcustom` action; the
companion cannot use it. If only the built-in one is present, adding ODL
Designer stops and tells you what to do: see "Installing the custom
OpenDisplay integration" below. Every refusal about OpenDisplay ends with the
steps for its case (also as a repair issue after a restart).

### Installing the custom OpenDisplay integration

1. **Settings → Marketplace**, search for **OpenDisplay** and install it
   (version 4.0.0 or newer). If it is not listed, add
   `https://github.com/OpenDisplay/Home_Assistant_Integration` as a custom
   repository of type **Integration** first.
2. The Marketplace asks you to confirm that it **replaces the built-in
   OpenDisplay integration**. Confirm: that is the point. After the restart,
   Home Assistant loads the custom one for everything you set up.
3. **Restart Home Assistant**, then add Visual Designer for OpenDisplay again.

Your existing OpenDisplay displays are kept: both integrations store their
entries as config entry version 1 with no migration step, and the built-in
one never rewrites entry data. A display only appears in Visual Designer for OpenDisplay once
the custom integration has cached its device config, which it does when it
connects to the device after the restart.

## Install

### From the Marketplace (Home Assistant 2026.11+)

Visual Designer for OpenDisplay is not in the Marketplace catalog yet; add this repository as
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
3. Open **Visual Designer for OpenDisplay** in the Marketplace and **Install** (the latest
   version is preselected). Confirm the "install at your own risk" warning.
4. Restart Home Assistant when the Marketplace asks for it.
5. **Settings → Devices & services → Add integration → Visual Designer for OpenDisplay**.
   There is nothing to configure. The "Visual Designer" panel appears in the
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
**⋮ → Install another version** on Visual Designer for OpenDisplay in the Marketplace (the last
30 releases are listed); restoring a backup is the safer way.

Not every listed version is installable: this repository released the
designer long before it shipped this integration. **The first installable
version is the first release after the integration shipped** (its release
notes say so); older entries in the list are designer-only releases, and
picking one fails with "Version … is missing the hacs.json file required
for installation".

### Uninstall

1. **Settings → Devices & services → Visual Designer for OpenDisplay → ⋮ → Delete** (removes
   the entry and the panel).
2. In the Marketplace, open Visual Designer for OpenDisplay → **⋮ → Uninstall**, then restart.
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

### Testing a pull request

Every pull request builds the integration and keeps the zip for 14 days, so a
change can be tried on a real Home Assistant before it is merged. The zip is
only there when the pull request's `ha-companion` check is green: it is
uploaded after the build, the lint and both test legs passed, so a failing
pull request offers none. **It is
unmerged code that nobody has reviewed yet, and it runs inside your Home
Assistant: only install a pull request whose author and changes you trust.**

1. On the pull request, open **Checks**, pick the **GitHub Pages** workflow
   run and download the artifact `odl_designer-pr-<number>` from its summary
   page. That needs a GitHub login, and the artifact is gone once it expired.
2. GitHub wraps the artifact in a zip of its own: unpack the download, then
   unzip the `odl_designer.zip` inside it into
   `<config>/custom_components/odl_designer/`, replacing what is there (the
   integration's files sit at the zip's root, `manifest.json` among them).
3. Restart Home Assistant, then reload the browser page.

The build's `manifest.json` carries version `0.0.0+pr.<number>`, which is
what Home Assistant reports for the integration, so it cannot be mistaken
for a release. The Marketplace does not know a build installed by hand: it
may keep showing the release it installed, and may offer that release as an
update. Do not take the update while you are testing. To go back, reinstall
the released version from the Marketplace (**⋮ → Install another version**,
as under "Updates") and restart.

## Using it

- **Display** picker: lists every OpenDisplay display Home Assistant knows
  (not the ones you disabled in Home Assistant), and follows changes live: a display added, reconfigured or removed while
  the panel is open appears, updates or disappears without a reload. A
  display OpenDisplay cannot send to right now stays in the list, marked
  **(unavailable)**. Pick it (or keep it picked) and the box under the
  picker says why, for example "OpenDisplay is waiting for the display to
  answer and retries by itself. This is usual after a firmware update or a
  repair and while a battery display sleeps; it is available here as soon as
  OpenDisplay has set it up." That box is the one place for this: there is
  no separate banner. The design keeps the display's size and colours
  meanwhile, as OpenDisplay last read them (they may change once the display
  is set up again, for example after a firmware update that changes its
  configuration). **Send to display** is disabled, and the mark and the box go
  away by themselves once OpenDisplay reaches the display again (Home
  Assistant retries on a timer, or as soon as Bluetooth hears it). The same
  goes for a display with one of the two repairs open for which OpenDisplay
  refuses to send (a firmware 3 display that cannot draw its panel yet, or a
  display that lost its settings): finish it under **Settings → Repairs**.
  A display that is being set up is marked for that moment as well, so the
  mark can appear briefly whenever OpenDisplay reloads a display. There is
  no display preview of a display OpenDisplay has not set up: the preview
  area says "No display preview while this display is unavailable" (the
  reason stays in the box under the picker) and shows the preview again
  with your next edit once the display is back. A display with an open
  repair keeps its preview.
  Until the first list arrives the panel says it is waiting for it; a
  display that cannot be listed at all (for example an unknown colour
  scheme, or no device in Home Assistant) is left out and named in a visible
  error, the others stay usable. Picking a display locks size and colours to
  it; rotation stays your choice. **Virtual display** is a free canvas.
- **Open device**: while a display is picked, the button left of the lock in
  the **Display config** heading opens that display's device page in Home
  Assistant (battery, firmware, its entities, OpenDisplay's own settings) in
  a **new browser tab**, so the design stays open as it is. It is there for
  an unavailable display too, which is where such a display gets fixed.
  There is no button on the Virtual display. The new tab is Home Assistant
  on the address you are already using; if you did not choose "Keep me
  logged in", Home Assistant asks you to log in again there.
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
  separate from the standalone designer's), and so is the display you
  picked: it is picked again if it is in the first display list Home
  Assistant sends when the page opens; otherwise the page starts as if
  nothing was picked and keeps your pick for a later visit. Another browser
  or device starts empty.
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
of its config entries, parsed with the same library stock uses: the config
bytes in `cached_state` → `config_tlv` (stock 4.0.1 and later), or the
config JSON in `cached_state` → `config` (stock 4.0.0). OpenDisplay
sends only to a config entry that is **loaded**. A display whose entry is
not loaded (waiting for the display, being set up, failed) is listed all the
same, marked unavailable, with its size and colours as OpenDisplay last read
them; an entry you disabled, or a discovery you ignored, is not listed.

### What the tests cannot see

The tests run the real OpenDisplay release against a **simulated display**
(`ha/tests/simulated_display.py`): it answers the commands OpenDisplay uses
to read and write a display's configuration, so OpenDisplay's own setup,
firmware 3 repair and `drawcustom` run unmodified
(`ha/tests/test_stock_contract.py`). They prove that the companion offers
exactly the displays OpenDisplay can draw on, with the size and colours
OpenDisplay prepares, before and after the repair, and that an open panel
is told when a display leaves and returns.

They do not prove anything about real hardware: no real firmware, no real
Bluetooth, no firmware install (only the reload that ends one), no timing.
How long a real display stays unreachable after an update or a repair, and
what it advertises meanwhile, is assumed. One real firmware 3.4.0 display's
diagnostics were compared with what the simulation produces (same
configuration blocks); nothing else was checked on hardware.

All of this lives in one module (`custom_components/odl_designer/stock.py`)
and is tested against the real stock release this repository pins. If a
future stock release changes that private layout, the display list fails
with an error naming the config entry and the missing part — it does not
guess. Sending is unaffected, since it uses stock's public action.

## Following stock releases

The companion's tests run against **one** stock release, pinned in
`tools/haStock.ts` (version, download URL, sha256): the latest one, because
that is what the Marketplace installs. Currently **4.3.0**.

| Stock | Status |
|-------|--------|
| 4.3.0 | Tested on every pull request (both Home Assistant legs). |
| 4.0.0, 4.0.1, 4.1.0, 4.1.1, 4.2.0 | Supported. The whole test suite passed against each of them once (2026-12-13), with the libraries a new install gets (py-opendisplay 8.16.0) and, for 4.0.0, also with the ones it first shipped with (8.9.1). Not re-run automatically. |
| Newer than the pin | Not tested yet. Nothing stops you; the two things that can break are listed below. |
| Older than 4.0.0 | Refused when you add Visual Designer for OpenDisplay. |

What a stock release can change under the companion, and what you would see:

- **Where it caches the device config.** 4.0.1 moved it (`config` JSON to
  `config_tlv` bytes). A layout the companion does not know empties the
  display list with an error naming the entry; nothing is guessed.
- **What `drawcustom` does with a call.** 4.2.0 added drive modes: a
  firmware 3 display can offer a "Display mode" select, and a call that
  names no `drive_mode` is dithered for the selected mode. The preview
  renders the ordinary upload, so Send and "Copy action YAML" always carry
  `drive_mode: default` (releases before 4.2.0 ignore the key). A new
  option of that kind would make the display differ from the preview until
  the companion knows it.

A scheduled job (`.github/workflows/stock-drift.yml`) does two things every
day, both runnable on a laptop:

- `npm run test:ha:latest`: if upstream's latest release is not the pinned
  one, it is downloaded next to the pin and the Home Assistant tests run
  against it. Red here means the companion is broken beside the release new
  users install. It runs nothing while the pin is the latest release. The
  test libraries stay those of the pinned release, so a failure can also
  mean the new release needs newer libraries (step 2 below).
- `npm run ha:stock:latest`: fails while the pinned release is not
  upstream's latest, so the pin gets moved.

The first step **runs upstream's newest release without a recorded hash**:
nobody here has read that code, and the pin's sha256 does not cover it. That
is accepted because finding out on the day of a release is the point, and
because the job is isolated: it writes no cache (nothing it leaves behind
can reach the release or Pages workflows), its checkout keeps no
credentials, and its token can only read this public repository. On a
laptop, `npm run test:ha:latest` runs that same code **with your own
privileges**; run it only if you would install that release anyway.

Red only in the second step: a new release the known tests pass beside.
What neither proves: anything the tests do not already provoke (4.2.0's
drive modes changed a send without failing one existing test), and
anything about real displays ([What the tests cannot
see](#what-the-tests-cannot-see)). The job posts nothing; you see it as a
failed scheduled run. To follow a new release:

1. Set `STOCK_RELEASE` in `tools/haStock.ts` to the new version, its
   `opendisplay.zip` URL and the zip's sha256 (`shasum -a 256`).
2. Set the libraries in `ha/pyproject.toml` to what the new release's
   `manifest.json` `requirements` make a new install resolve to, then
   `uv lock --directory ha`.
3. `npm run build:ha && npm run test:ha && npm run test:ha:min`. A failure
   in `test_displays.py` is the cache layout (`stock.py`); in
   `test_send_parity.py`, `test_rotation_parity.py`,
   `test_drive_mode_parity.py` or `test_send_e2e.py` it is the send.
4. Read the release's `services.py` diff for new `drawcustom` options and
   anything that picks a default per device: the tests above only catch a
   difference they already know how to provoke.
5. Update the table above.

To check an older release again, point the pin at it and run the same
commands; the fixtures store entries the way the pinned release does.

## Limits

- Display discovery depends on stock's private cache layout (above).
- The preview is deliberately stricter than stock's send (4.0.0 through
  4.3.0), which reads any file or URL the payload names. So a payload can send but not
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
- Work is kept per browser, not per Home Assistant user or device. Tabs of
  the same browser share it: with the panel open in two tabs, the last edit
  in either one is what a reload brings back.
- Only `drawcustom` sends are supported; the built-in `upload_image` is not.
- A display's drive modes (stock 4.2.0 and later, firmware 3 devices: the
  "Display mode" select, e.g. a 16-colour mode) are not used: the designer
  always sends on the ordinary upload (`drive_mode: default`), because that
  is what it can preview. To send a design in another drive mode, copy the
  action YAML and change `drive_mode` there.

## Migrating from the designer fork

If you used the fork `schlomo/OD_Home_Assistant_Integration` (which bundled
the designer into its own `opendisplay` integration), follow these steps in
this order. **Do not use "Uninstall" on the fork in the Marketplace.**

The fork's config entries belong to the `opendisplay` domain. On Home
Assistant 2026.11 and newer the Marketplace refuses to uninstall a
repository while its domain has config entries, and offers **Delete and
uninstall** instead. That deletes your displays, devices and entities. You
would have to set every display up again.

1. **Back up Home Assistant** (Settings → System → Backups).
2. **Copy your designs out** of the fork's panel: its YAML. Designs the
   fork's panel kept in the browser do not carry over.
3. **Delete the fork's folder by hand**: `<config>/custom_components/opendisplay`
   (File editor, Samba, SSH). Do not delete any OpenDisplay config entry or
   device.
4. **Restart Home Assistant.** Without that folder, Home Assistant falls
   back to its built-in OpenDisplay integration for the existing entries
   (the displays stay, but without `drawcustom`). The restart is also what
   makes the Marketplace notice that the fork's files are gone.
5. **Remove the fork's custom repository**: Marketplace → ⋮ → Custom
   repositories → remove `schlomo/OD_Home_Assistant_Integration`. Skip this
   if you never added it there (a manual install).
6. **Install OpenDisplay** from the Marketplace as described in
   "Installing the custom OpenDisplay integration" and confirm that it
   replaces the built-in integration.
7. **Restart Home Assistant.**
8. **Install the companion** ([Install](#install)), restart if asked, add
   **Visual Designer for OpenDisplay**.

The fork's own designer panel disappears with step 3; the companion's
"Visual Designer" panel replaces it.

If the fork is still installed, adding Visual Designer for OpenDisplay stops with "The designer
fork is installed under the OpenDisplay name" and lists these steps; a repair
issue shows them too.

### What is verified, and how

Checked in the source of Home Assistant 2026.12.0 (not tried on a live
system unless stated):

- `components/marketplace/websocket/repository.py`,
  `marketplace_repository_uninstall`: answers `repository_in_use` when the
  integration's domain has any config entry; the frontend then offers
  "Delete and uninstall" (`ui.panel.marketplace.dialog.in_use` in the
  frontend translations). There is no uninstall that only removes files.
  *The in-use dialog was also seen on a live system.*
- `components/marketplace/websocket/repositories.py`,
  `marketplace_repositories_remove`: refuses to remove a custom repository
  while it counts as installed (`repository_installed`: "Uninstall … first").
  That is why step 3 and 4 come before step 5.
- `components/marketplace/utils/data.py`, `_async_forget_deleted_installs`:
  runs when the Marketplace restores its state at startup, and marks a
  repository whose folder is gone as no longer installed. Not at any other
  time, hence the restart in step 4.
- `components/marketplace/repositories/integration.py`,
  `async_pre_install`: installing a repository is refused
  ("The opendisplay directory belongs to …") while another installed
  repository has the same domain. So installing OpenDisplay straight over
  the fork's folder, without the restart in step 4, is refused rather than
  leaving two repositories in one folder.
- `components/opendisplay/` (built-in): no `async_migrate_entry`, no config
  flow `VERSION` (so version 1), and nothing writes the entry data except
  re-authentication and options. So the fallback in step 4 leaves the
  entries as they are.
  *The fallback to the built-in integration was seen on a live system;
  that no entry data changes is concluded from the source only.*
- The custom OpenDisplay 4.0.0 has no migration and no `VERSION` either.
  From 4.0.1 on it does migrate: at setup in step 6 it rewrites each entry
  (minor version 2, the cached device config moves from `config` to
  `config_tlv`, see [Following stock releases](#following-stock-releases)).
  The displays stay. Going back to the fork or to OpenDisplay 4.0.0 after
  that is **not verified**; the backup from step 1 is the way back.
- `components/marketplace/exceptions.py`, `ReplacesBuiltInNotConfirmedError`
  (`replaces_built_in_not_confirmed`), raised by `_async_pre_install` in
  `repositories/base.py` for a first install whose domain is a built-in
  integration: the install dialog (`dialog_install.replaces_built_in_*` in
  the frontend translations) says "This replaces the built-in opendisplay
  integration", that Home Assistant loads the custom one after a restart,
  that devices you set up "may stop working", and has a checkbox "I
  understand this replaces the built-in integration" you must tick. Seen in
  the source's translations, not on a live system. To go back, uninstall it
  and restart.

Not verified at all: that OpenDisplay is listed in the Marketplace catalog
(the custom-repository fallback in step 1 covers both cases), and the whole
procedure end to end on a live system.

## Troubleshooting

| Symptom | Cause |
|---------|-------|
| "…only the built-in Home Assistant OpenDisplay integration is installed…" | Install OpenDisplay from the Marketplace, confirm that it replaces the built-in one, restart Home Assistant, add Visual Designer for OpenDisplay again ("Installing the custom OpenDisplay integration"). |
| "…The OpenDisplay custom integration is not installed…" | Install OpenDisplay from the Marketplace, restart Home Assistant, add Visual Designer for OpenDisplay again. |
| "…The installed OpenDisplay integration is too old…" | Update OpenDisplay in the Marketplace to 4.0.0 or newer, restart Home Assistant, add Visual Designer for OpenDisplay again. |
| "…OpenDisplay is installed, but Home Assistant cannot use it…" | Restart Home Assistant; if it comes back, reinstall OpenDisplay from the Marketplace and restart again; if it still comes back, report the problem text. |
| "Home Assistant could not install them … Restart Home Assistant once it is online" (repair issue "Visual Designer for OpenDisplay is waiting for the OpenDisplay libraries") | Stock's libraries could not be installed, usually because Home Assistant was offline while starting. Home Assistant does not retry a failed install until it restarts: restart it once it is online. |
| "This browser does not keep the designer's work" / "Your saved work could not be loaded" / "Your work is not being saved in this browser" | See "Your work is kept" above. |
| "The designer fork is installed under the OpenDisplay name…" | The fork is installed; follow "Migrating from the designer fork" in order, and never "Delete and uninstall". |
| "… is not available to non-administrator users" | The source is outside `/local/`, media and font folders; move it there or ask an administrator. |
| Preview: "plot: you may not read the history of …" | Your user may not read that entity. |
| Display list empty | OpenDisplay has no display, or none that can be listed; a display that cannot be listed is named in the error above the designer. |
| A display is marked **(unavailable)**: "OpenDisplay is waiting for the display to answer…" | OpenDisplay could not reach the display when it last (re)loaded it, typically after a firmware update or a repair. It retries by itself; waking the display or reloading the OpenDisplay entry speeds it up. The panel updates without a page reload. |
| A display stays marked (unavailable), or missing, until you reload the page | Not expected, unless the companion was updated while this browser tab was open: reload the page once after every update (an open tab keeps running the old panel). Please report it with the Home Assistant log at **info** level for `homeassistant.config_entries` and **debug** for `custom_components.odl_designer`, and the browser console of the open panel. |
| "OpenDisplay entry '…' has no data['cached_state']['config_tlv'] or ['config']" | Stock entry exists but has not cached the device's config yet (let stock connect to the device once), or a newer stock release changed its layout (report it). |
| Preview: "font … not found …" | The font is in none of the font folders and is not built in; stock's send would fail on it too. |
| Preview: "… is not allowed" | Add the directory/URL to `allowlist_external_dirs` / `allowlist_external_urls`. |
| Setup fails "… has no assembled panel" | The source tree was copied instead of `dist-ha/…` or the release zip. |
| Marketplace install fails "file not downloaded" | The default branch was picked instead of a release (it is not installable), the release's `odl_designer.zip` was removed (report it; the maintainer re-runs the release job), or GitHub was unreachable or rate-limited the download (retry later; connecting GitHub in the Marketplace raises the limit). |
