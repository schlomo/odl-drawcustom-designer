"""The displays the panel can target, read from real stock entries through stock.py.

They are a websocket subscription: the current list at once, and a fresh one
whenever a stock entry loads, unloads or changes its data (the panel may be
open while Home Assistant is still setting stock up).
"""

from __future__ import annotations

from collections.abc import Callable

from homeassistant.config_entries import (
    SOURCE_IGNORE,
    ConfigEntry,
    ConfigEntryDisabler,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr, issue_registry as ir
from opendisplay import ColorScheme
import pytest
from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

from .conftest import AddStockDisplay
from .displays import BWR, BWRY, MONO, Panel, cached_state, cached_state_4_0_0


async def _subscribe(
    hass: HomeAssistant, ws_client: WebSocketGenerator, token: str | None = None
) -> tuple[MockHAClientWebSocket, dict]:
    client = await (ws_client(hass, token) if token else ws_client(hass))
    await client.send_json_auto_id({"type": "odl_designer/subscribe_displays"})
    return client, await client.receive_json()


async def _next(client: MockHAClientWebSocket) -> dict:
    message = await client.receive_json()
    assert message["type"] == "event", message
    return message["event"]


async def _displays(
    hass: HomeAssistant, ws_client: WebSocketGenerator, token: str | None = None
) -> dict:
    """Subscribe and return the first list."""
    client, result = await _subscribe(hass, ws_client, token)
    assert result["success"], result
    return await _next(client)


def _ids(event: dict) -> list[str]:
    return [target["id"] for target in event["displays"]]


def _unavailable(event: dict) -> dict[str, str]:
    """Return the reason of every display that is listed as unavailable, by label."""
    return {
        target["label"]: target["unavailable"]
        for target in event["displays"]
        if "unavailable" in target
    }


@pytest.mark.usefixtures("companion")
async def test_mono_bwr_bwry_panels_become_targets(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Each loaded display arrives with its geometry and its own palette."""
    added = {panel.name: await add_stock_display(panel) for panel in (MONO, BWR, BWRY)}
    answer = await _displays(hass, hass_ws_client)
    assert answer["error"] is None
    by_label = {target["label"]: target for target in answer["displays"]}
    assert answer["www_dir"] == hass.config.path("www")

    expected_inks = {
        MONO: {"black", "white"},
        BWR: {"black", "white", "red"},
        BWRY: {"black", "white", "red", "yellow"},
    }
    for panel in (MONO, BWR, BWRY):
        target = by_label[f"OpenDisplay {panel.name}"]
        # The id is the device registry id: the panel sends to it and opens
        # its device page (/config/devices/device/<id>) with it.
        assert target["id"] == added[panel.name].device_id
        (device,) = dr.async_entries_for_config_entry(
            dr.async_get(hass), added[panel.name].entry.entry_id
        )
        assert target["id"] == device.id
        spec = target["display"]
        assert (spec["pixelWidth"], spec["pixelHeight"]) == (panel.width, panel.height)
        assert (spec["renderWidth"], spec["renderHeight"]) == (
            panel.width,
            panel.height,
        )
        assert spec["rotationDegrees"] == 0
        assert spec["colorScheme"] == panel.color_scheme.value
        assert set(spec["availableColors"]) == expected_inks[panel]
        assert set(spec["colorMap"]) == expected_inks[panel]
        assert all(
            len(hex_) == 7 and hex_.startswith("#")
            for hex_ in spec["colorMap"].values()
        )


@pytest.mark.usefixtures("companion")
async def test_mounting_rotation_swaps_the_drawing_surface(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """A panel mounted at 90 degrees is designed portrait."""
    await add_stock_display(
        Panel("Rotated BWR", 296, 128, ColorScheme.BWR, rotation=90)
    )
    (target,) = (await _displays(hass, hass_ws_client))["displays"]
    spec = target["display"]
    assert spec["rotationDegrees"] == 90
    assert (spec["renderWidth"], spec["renderHeight"]) == (128, 296)


@pytest.mark.usefixtures("companion")
async def test_non_admin_users_get_the_displays(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """The panel is for every user, so is its data."""
    await add_stock_display(BWR)
    answer = await _displays(hass, hass_ws_client, hass_read_only_access_token)
    assert len(answer["displays"]) == 1


@pytest.mark.usefixtures("companion")
async def test_a_stock_entry_that_is_not_set_up_is_listed_as_unavailable(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Only LOADED stock entries can be sent to; the rest stays listed, with the reason."""
    kept = await add_stock_display(BWR)
    gone = await add_stock_display(MONO)
    assert await hass.config_entries.async_unload(gone.entry.entry_id)
    answer = await _displays(hass, hass_ws_client)
    assert answer["error"] is None
    # Still the same target (its device id), still described from stock's cache.
    assert _ids(answer) == [kept.device_id, gone.device_id]
    (reason,) = _unavailable(answer).values()
    assert _unavailable(answer) == {"OpenDisplay Small Mono": reason}
    assert "not set it up" in reason
    spec = answer["displays"][1]["display"]
    assert (spec["pixelWidth"], spec["pixelHeight"]) == (MONO.width, MONO.height)


@pytest.mark.usefixtures("companion")
async def test_a_disabled_stock_display_is_not_listed(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """The user disabled it on purpose: the one working display stays the only target."""
    working = await add_stock_display(BWR)
    disabled = await add_stock_display(MONO)
    await hass.config_entries.async_set_disabled_by(
        disabled.entry.entry_id, ConfigEntryDisabler.USER
    )
    await hass.async_block_till_done()
    answer = await _displays(hass, hass_ws_client)
    assert _ids(answer) == [working.device_id]
    assert _unavailable(answer) == {}
    assert answer["error"] is None


@pytest.mark.usefixtures("companion")
async def test_only_a_display_stock_has_not_set_up_is_marked_as_not_set_up(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """The panel asks for no preview of a display that is not set up; a repair keeps it."""
    from custom_components.opendisplay import repairs

    repaired = await add_stock_display(BWR)
    gone = await add_stock_display(MONO)
    assert await hass.config_entries.async_unload(gone.entry.entry_id)
    ir.async_create_issue(
        hass,
        "opendisplay",
        repairs.settings_lost_issue_id(repaired.entry),
        is_fixable=True,
        severity=ir.IssueSeverity.ERROR,
        translation_key="settings_lost",
        data={"entry_id": repaired.entry.entry_id},
    )
    answer = await _displays(hass, hass_ws_client)
    assert len(_unavailable(answer)) == 2
    assert {
        target["id"]: target.get("set_up", True) for target in answer["displays"]
    } == {
        repaired.device_id: True,
        gone.device_id: False,
    }


@pytest.mark.usefixtures("companion")
async def test_a_display_without_a_device_is_named_in_the_error_set_up_or_not(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Without a device there is no target to list: the display is named instead."""
    display = await add_stock_display(MONO)
    registry = dr.async_get(hass)
    registry.async_update_device(
        display.device_id,
        new_connections={(dr.CONNECTION_BLUETOOTH, "AA:BB:CC:DD:EE:F0")},
    )
    await hass.async_block_till_done()
    set_up = await _displays(hass, hass_ws_client)
    assert set_up["displays"] == []
    assert "OpenDisplay Small Mono" in set_up["error"]
    assert "no device" in set_up["error"]

    assert await hass.config_entries.async_unload(display.entry.entry_id)
    registry.async_remove_device(display.device_id)
    await hass.async_block_till_done()
    answer = await _displays(hass, hass_ws_client)
    assert answer["displays"] == []
    assert "OpenDisplay Small Mono" in answer["error"]
    assert "not set it up" in answer["error"]
    assert "no device" in answer["error"]
    assert ".;" not in answer["error"]
    assert ".." not in answer["error"]


@pytest.mark.usefixtures("companion")
async def test_the_only_device_of_an_entry_is_not_its_display_without_the_bluetooth_connection(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """A target's id is the device stock sends to; no other device stands in for it."""
    display = await add_stock_display(MONO)
    assert await hass.config_entries.async_unload(display.entry.entry_id)
    dr.async_get(hass).async_update_device(
        display.device_id,
        name_by_user="Hallway tag",
        new_connections={(dr.CONNECTION_BLUETOOTH, "AA:BB:CC:DD:EE:F0")},
    )
    await hass.async_block_till_done()
    answer = await _displays(hass, hass_ws_client)
    assert answer["displays"] == []
    assert "OpenDisplay Small Mono" in answer["error"]
    assert "no device" in answer["error"]


@pytest.mark.usefixtures("companion")
async def test_a_display_that_is_not_set_up_is_its_bluetooth_device_among_several(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Another device of the entry changes neither the target nor its id."""
    display = await add_stock_display(MONO)
    assert await hass.config_entries.async_unload(display.entry.entry_id)
    dr.async_get(hass).async_get_or_create(
        config_entry_id=display.entry.entry_id,
        connections={(dr.CONNECTION_BLUETOOTH, "AA:BB:CC:DD:EE:F1")},
        name="Second device",
    )
    await hass.async_block_till_done()
    answer = await _displays(hass, hass_ws_client)
    assert answer["error"] is None
    assert _ids(answer) == [display.device_id]
    assert list(_unavailable(answer)) == ["OpenDisplay Small Mono"]


@pytest.mark.usefixtures("companion")
async def test_an_ignored_stock_discovery_is_not_a_display(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """A discovery the user chose to ignore is no display: neither listed nor in the error."""
    kept = await add_stock_display(BWR)
    MockConfigEntry(
        domain="opendisplay",
        title="Ignored",
        unique_id="AA:BB:CC:DD:EE:99",
        source=SOURCE_IGNORE,
    ).add_to_hass(hass)
    answer = await _displays(hass, hass_ws_client)
    assert _ids(answer) == [kept.device_id]
    assert _unavailable(answer) == {}


@pytest.mark.usefixtures("companion")
async def test_an_entry_that_cannot_be_judged_is_named_and_leaves_the_others_listed(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A failure while judging one entry costs that entry only."""
    from custom_components.odl_designer import stock

    kept = await add_stock_display(BWR)
    gone = await add_stock_display(MONO)
    broken = await add_stock_display(BWRY)
    assert await hass.config_entries.async_unload(gone.entry.entry_id)
    reason = stock.not_set_up_reason

    def failing_for_one(entry: ConfigEntry) -> str | None:
        if entry is broken.entry:
            raise RuntimeError("state exploded")
        return reason(entry)

    monkeypatch.setattr(stock, "not_set_up_reason", failing_for_one)
    answer = await _displays(hass, hass_ws_client)
    assert _ids(answer) == [kept.device_id, gone.device_id]
    assert list(_unavailable(answer)) == ["OpenDisplay Small Mono"]
    assert "state exploded" in answer["error"]
    assert broken.entry.title in answer["error"]


@pytest.mark.usefixtures("companion")
async def test_only_a_stock_repair_that_blocks_sending_makes_a_display_unavailable(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Stock refuses to send for two of its repairs; its others say nothing about sending."""
    from custom_components.opendisplay import repairs

    display = await add_stock_display(BWR)
    entry = display.entry
    client, result = await _subscribe(hass, hass_ws_client)
    assert result["success"], result
    assert _unavailable(await _next(client)) == {}

    repairs.async_update_esp_usb_move_issue(hass, entry, [("board", "Board")])
    await hass.async_block_till_done()
    assert repairs.esp_usb_move_issue_id(entry) in {
        issue_id for _, issue_id in ir.async_get(hass).issues
    }

    ir.async_create_issue(
        hass,
        "opendisplay",
        repairs.settings_lost_issue_id(entry),
        is_fixable=True,
        severity=ir.IssueSeverity.ERROR,
        translation_key="settings_lost",
        data={"entry_id": entry.entry_id},
    )
    assert repairs.async_display_lost_settings(hass, entry)
    # The first event since the subscription began is the blocking repair's:
    # the offer to move over USB caused none.
    blocked = await _next(client)
    assert _ids(blocked) == [display.device_id]
    (reason,) = _unavailable(blocked).values()
    assert list(_unavailable(blocked)) == ["OpenDisplay Medium BWR"]
    assert "refuses to send" in reason

    # Stock asks whether the issue exists, so ignoring it changes nothing.
    ir.async_ignore_issue(
        hass, "opendisplay", repairs.settings_lost_issue_id(entry), True
    )
    await hass.async_block_till_done()
    ir.async_delete_issue(hass, "opendisplay", repairs.settings_lost_issue_id(entry))
    assert _unavailable(await _next(client)) == {}


@pytest.mark.usefixtures("companion")
async def test_unexpected_stock_layout_fails_loudly_naming_the_entry(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """A stock release that stores its device config elsewhere is an error, never a guessed display."""
    display = await add_stock_display(BWR)
    hass.config_entries.async_update_entry(
        display.entry, data={"cached_state": {"firmware": {}}}
    )
    answer = await _displays(hass, hass_ws_client)
    assert answer["displays"] == []
    assert "OpenDisplay Medium BWR" in answer["error"]
    assert "cached_state" in answer["error"]


@pytest.mark.usefixtures("companion")
async def test_an_entry_stock_4_0_0_wrote_is_a_target_after_updating_stock(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Whatever the pinned stock release makes of a 4.0.0 entry, its display is listed."""
    display = await add_stock_display(
        Panel("Kept", 296, 128, ColorScheme.BWR, rotation=90), written_by_4_0_0=True
    )
    answer = await _displays(hass, hass_ws_client)
    assert answer["error"] is None
    (target,) = answer["displays"]
    assert target["id"] == display.device_id
    assert target["display"]["rotationDegrees"] == 90


@pytest.mark.usefixtures("companion")
@pytest.mark.parametrize("layout", [cached_state, cached_state_4_0_0])
async def test_both_stock_cache_layouts_are_read(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
    layout: Callable[[Panel], dict],
) -> None:
    """Stock 4.0.0 cached config JSON, 4.0.1 and later cache the config bytes."""
    display = await add_stock_display(BWR)
    # Nothing of the panel the entry was set up with: every value is read anew.
    other = Panel(BWR.name, BWRY.width, BWRY.height, BWRY.color_scheme, rotation=90)
    hass.config_entries.async_update_entry(
        display.entry, data={"cached_state": layout(other)}
    )
    answer = await _displays(hass, hass_ws_client)
    assert answer["error"] is None
    (target,) = answer["displays"]
    spec = target["display"]
    assert spec["rotationDegrees"] == 90
    assert (spec["pixelWidth"], spec["pixelHeight"]) == (BWRY.width, BWRY.height)
    assert spec["colorScheme"] == ColorScheme.BWRY.value


_VALID_TLV = cached_state(BWR)["config_tlv"]


@pytest.mark.usefixtures("companion")
@pytest.mark.parametrize(
    "config_tlv",
    [
        pytest.param("not hex", id="non-hex string"),
        pytest.param(_VALID_TLV[: len(_VALID_TLV) // 4 * 2], id="truncated bytes"),
        pytest.param(_VALID_TLV[:5], id="odd number of hex digits"),
        pytest.param(1234, id="number"),
        pytest.param(None, id="null"),
        pytest.param(["ab"], id="list"),
        pytest.param("", id="empty string"),
    ],
)
async def test_an_unreadable_cached_config_is_an_error_naming_the_entry(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
    config_tlv: object,
) -> None:
    """Cached config bytes py-opendisplay cannot read are reported, never a guessed display."""
    readable = await add_stock_display(MONO)
    broken = await add_stock_display(BWR)
    hass.config_entries.async_update_entry(
        broken.entry,
        data={"cached_state": cached_state(BWR) | {"config_tlv": config_tlv}},
    )
    answer = await _displays(hass, hass_ws_client)
    assert _ids(answer) == [readable.device_id]
    assert "OpenDisplay entry 'OpenDisplay Medium BWR' has" in answer["error"]
    assert "OpenDisplay Small Mono" not in answer["error"]


async def test_displays_refused_while_companion_not_loaded(
    hass: HomeAssistant, companion: ConfigEntry, hass_ws_client: WebSocketGenerator
) -> None:
    """The command answers an error once the entry is unloaded."""
    assert await hass.config_entries.async_unload(companion.entry_id)
    _, answer = await _subscribe(hass, hass_ws_client)
    assert answer["error"]["code"] == "not_loaded"


@pytest.mark.usefixtures("companion")
async def test_a_stock_entry_loading_later_is_pushed(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """The panel opened before stock finished setting up still gets the display."""
    client, result = await _subscribe(hass, hass_ws_client)
    assert result["success"], result
    assert _ids(await _next(client)) == []
    display = await add_stock_display(BWR)
    event = await _next(client)
    while _ids(event) != [display.device_id]:
        event = await _next(client)
    assert event["error"] is None


@pytest.mark.usefixtures("companion")
async def test_an_unloaded_entry_turns_unavailable_and_a_data_change_is_pushed(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Unload marks the display unavailable; new cached data changes a spec."""
    kept = await add_stock_display(BWR)
    gone = await add_stock_display(MONO)
    client, result = await _subscribe(hass, hass_ws_client)
    assert result["success"], result
    assert sorted(_ids(await _next(client))) == sorted([kept.device_id, gone.device_id])
    assert await hass.config_entries.async_unload(gone.entry.entry_id)
    event = await _next(client)
    while list(_unavailable(event)) != ["OpenDisplay Small Mono"]:
        event = await _next(client)
    assert sorted(_ids(event)) == sorted([kept.device_id, gone.device_id])

    rotated = Panel(BWR.name, BWR.width, BWR.height, BWR.color_scheme, rotation=90)
    hass.config_entries.async_update_entry(
        kept.entry, data={"cached_state": cached_state(rotated)}
    )
    event = await _next(client)
    while event["displays"][0]["display"]["rotationDegrees"] != 90:
        event = await _next(client)


@pytest.mark.usefixtures("companion")
async def test_unsubscribing_stops_the_updates(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """After unsubscribe_events no further list is sent."""
    client, result = await _subscribe(hass, hass_ws_client)
    assert result["success"], result
    await _next(client)
    await client.send_json_auto_id(
        {"type": "unsubscribe_events", "subscription": result["id"]}
    )
    assert (await client.receive_json())["success"]
    await add_stock_display(BWR)
    await client.send_json_auto_id({"type": "ping"})
    assert (await client.receive_json())["type"] == "pong"


@pytest.mark.usefixtures("companion")
async def test_one_broken_display_does_not_hide_the_others(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A display whose spec cannot be built (e.g. a palette error) is named, not fatal."""
    from custom_components.odl_designer import capabilities

    kept = await add_stock_display(BWR)
    broken = await add_stock_display(MONO)
    build_spec = capabilities._display_spec

    def failing_for_mono(display):
        if int(display.pixel_width) == MONO.width:
            raise ValueError("no palette for this panel")
        return build_spec(display)

    monkeypatch.setattr(capabilities, "_display_spec", failing_for_mono)
    answer = await _displays(hass, hass_ws_client)
    assert _ids(answer) == [kept.device_id]
    assert "OpenDisplay Small Mono" in answer["error"]
    assert "no palette for this panel" in answer["error"]
    assert broken.entry.entry_id in caplog.text


@pytest.mark.usefixtures("companion")
async def test_a_failed_build_is_an_error_event_and_the_subscription_lives_on(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Even a failure outside any one display reaches the panel, and later builds recover."""
    from custom_components.odl_designer import stock

    entries = stock.entries
    calls = 0

    def failing_once(hass_: HomeAssistant):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("registry exploded")
        return entries(hass_)

    monkeypatch.setattr(stock, "entries", failing_once)
    client, result = await _subscribe(hass, hass_ws_client)
    assert result["success"], result
    first = await _next(client)
    assert first["displays"] == []
    assert "registry exploded" in first["error"]

    display = await add_stock_display(BWR)
    event = await _next(client)
    while _ids(event) != [display.device_id]:
        event = await _next(client)
    assert event["error"] is None


@pytest.mark.usefixtures("companion")
async def test_renaming_a_display_is_pushed(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """The label follows a rename in the device registry."""
    display = await add_stock_display(BWR)
    client, result = await _subscribe(hass, hass_ws_client)
    assert result["success"], result
    await _next(client)
    dr.async_get(hass).async_update_device(display.device_id, name_by_user="Kitchen")
    event = await _next(client)
    assert [target["label"] for target in event["displays"]] == ["Kitchen"]


@pytest.mark.usefixtures("companion")
async def test_a_burst_of_device_changes_is_coalesced_and_others_are_ignored(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """N registry events cost a bounded number of builds; the last list is right."""
    from custom_components.odl_designer import websocket

    display = await add_stock_display(BWR)
    client, result = await _subscribe(hass, hass_ws_client)
    assert result["success"], result
    await _next(client)

    builds = 0
    build = websocket.async_displays_message

    async def counted(hass_: HomeAssistant):
        nonlocal builds
        builds += 1
        return await build(hass_)

    monkeypatch.setattr(websocket, "async_displays_message", counted)

    other = MockConfigEntry(domain="test")
    other.add_to_hass(hass)
    registry = dr.async_get(hass)
    for n in range(20):
        registry.async_get_or_create(
            config_entry_id=other.entry_id, identifiers={("test", f"other-{n}")}
        )
    await hass.async_block_till_done()
    assert builds == 0

    for n in range(50):
        registry.async_update_device(display.device_id, name_by_user=f"Name {n}")
    await hass.async_block_till_done()
    assert 1 <= builds <= 2
    event = await _next(client)
    while event["displays"][0]["label"] != "Name 49":
        event = await _next(client)
