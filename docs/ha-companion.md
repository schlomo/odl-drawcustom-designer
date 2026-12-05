# ODL Designer for Home Assistant (companion integration)

`odl_designer` is a small Home Assistant custom integration that adds this
designer as a sidebar panel ("ODL Designer") and sends what you draw to your
OpenDisplay displays. It is a **companion** to the OpenDisplay custom
integration ([OpenDisplay/Home_Assistant_Integration](https://github.com/OpenDisplay/Home_Assistant_Integration),
called "stock" below): it installs **beside** stock, does not modify it, and
is not an official OpenDisplay product.

Design record: [ADR-019](adr/ADR-019-ha-companion-integration.md). Packaging
status for HACS / the Marketplace: [`marketplace.md`](marketplace.md).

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

There is no release download yet (it arrives with the packaging PR, see
[`marketplace.md`](marketplace.md)). Until then, build from source:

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
assembled panel".

Restart Home Assistant, then **Settings → Devices & services → Add
integration → ODL Designer**. There is nothing to configure. The "ODL
Designer" panel appears in the sidebar for every logged-in user.

To remove: delete the integration entry, then the
`custom_components/odl_designer` directory. Stock is not affected.

## Using it

- **Display** picker: lists every OpenDisplay display whose config entry is
  loaded. Picking one locks size and colours to that display; rotation stays
  your choice. **Virtual display** is a free canvas.
- **Display preview** renders the payload in Home Assistant, the same way
  the send will (dither, palette, rotation), and shows the result.
  For the Virtual display it renders black/white.
- **Send to display** calls `opendisplay.drawcustom` for the picked display.
  Templates (`{{ … }}`) are rendered by Home Assistant with live states first.
- **Copy action YAML** copies the equivalent action call, for automations and
  scripts. Copying needs a secure context (HTTPS or `localhost`); on plain
  HTTP the button is disabled and its tooltip says why.
- **Load Demo** loads a demo that uses only entities every install has.

## Images and fonts

- `/local/<file>` in a `dlimg` URL means `<config>/www/<file>`, as in the HA
  frontend. The companion expands it to that path for preview **and** in the
  action it sends, because the send path reads files, not URLs.
- Any file the preview reads must be in an allowed directory
  (`allowlist_external_dirs`, `<config>/www` is allowed by default), any URL
  must be in `allowlist_external_urls`, both in `configuration.yaml`.
  Otherwise the preview says which source is not allowed.
- Fonts are found by name in `<config>/www/fonts`, `<config>/media/fonts` and
  `/media/fonts`, or by an absolute path inside an allowed directory.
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
- The preview enforces the allowlists; stock 4.0.0's own send does not yet,
  so a payload can send but not preview.
- On narrow (phone) layouts the panel has no sidebar menu button; use the
  browser's back navigation.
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
3. **Install the companion** (above), restart, add **ODL Designer**.

The fork's own designer panel disappears with step 1; the companion's
"ODL Designer" panel replaces it. Designs saved in the browser (IndexedDB) are
per URL and do not carry over — export the YAML first if you need it.

## Troubleshooting

| Symptom | Cause |
|---------|-------|
| "ODL Designer needs the OpenDisplay custom integration: …" | Stock missing, built-in only, or older than 4.0.0. |
| Display list empty | No stock config entry is loaded (device asleep and never cached, or entry disabled). |
| "OpenDisplay entry '…' has no data['cached_state']['config']" | Stock entry exists but has not cached the device's config yet (let stock connect to the device once), or a newer stock release changed its layout (report it). |
| Preview: "… is not allowed" | Add the directory/URL to `allowlist_external_dirs` / `allowlist_external_urls`. |
| Setup fails "… has no assembled panel" | The source tree was copied instead of `dist-ha/…`. |
