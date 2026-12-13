"""Plot history honours the requesting user's entity read permissions.

Home Assistant's own history API filters entity ids with the user's
`POLICY_READ`; the preview must not be a side door around it. A refused
entity is an explicit render error, never a silently empty plot. A plot's
`duration` is bounded so one preview cannot ask the recorder for years.
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant.common import MockUser
from pytest_homeassistant.components.recorder.common import async_wait_recording_done
from pytest_homeassistant.typing import ClientSessionGenerator

from custom_components.odl_designer.render import MAX_PLOT_DURATION_SECONDS

from .render_client import render

pytestmark = pytest.mark.usefixtures("companion", "config_dir")


def _plot(entity_id: str, duration: float = 3600) -> dict:
    return {
        "type": "plot",
        "data": [{"entity": entity_id}],
        "duration": duration,
        "x_start": 0,
        "y_start": 0,
        "x_end": 99,
        "y_end": 59,
    }


@pytest.fixture
async def history(hass: HomeAssistant) -> None:
    """Record numeric history for a visible and a hidden sensor."""
    for value in ("1", "5", "3"):
        hass.states.async_set("sensor.visible", value)
        hass.states.async_set("sensor.hidden", value)
        await hass.async_block_till_done()
    await async_wait_recording_done(hass)


@pytest.fixture
def restricted_user(hass_read_only_user: MockUser) -> MockUser:
    """Restrict the read-only user to sensor.visible."""
    hass_read_only_user.mock_policy(
        {"entities": {"entity_ids": {"sensor.visible": True}}}
    )
    return hass_read_only_user


async def _render_plot(client, entity_id: str, duration: float = 3600):
    return await render(
        client,
        {
            "display": {"width": 100, "height": 60},
            "payload": [_plot(entity_id, duration)],
        },
    )


@pytest.mark.usefixtures("history")
async def test_admin_plots_any_entity(
    hass: HomeAssistant, hass_client: ClientSessionGenerator
) -> None:
    """An administrator reads every entity's history, as in HA's history panel."""
    status, image = await _render_plot(await hass_client(), "sensor.hidden")
    assert status == 200, image


@pytest.mark.usefixtures("history", "restricted_user")
async def test_restricted_user_plots_what_they_may_read(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
) -> None:
    """A permitted entity plots for a restricted user."""
    client = await hass_client(hass_read_only_access_token)
    status, image = await _render_plot(client, "sensor.visible")
    assert status == 200, image


@pytest.mark.usefixtures("history", "restricted_user")
async def test_restricted_user_cannot_plot_a_hidden_entity(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
) -> None:
    """A refused entity is a clear render error, not an empty plot."""
    client = await hass_client(hass_read_only_access_token)
    status, answer = await _render_plot(client, "sensor.hidden")
    assert status == 400
    assert answer["message"] == ("plot: you may not read the history of sensor.hidden")


async def test_plot_duration_is_bounded(
    hass: HomeAssistant, hass_client: ClientSessionGenerator
) -> None:
    """A duration past the bound is refused before the recorder is asked."""
    client = await hass_client()
    status, answer = await _render_plot(
        client, "sensor.visible", MAX_PLOT_DURATION_SECONDS + 1
    )
    assert status == 400
    assert "duration" in answer["message"]
    assert str(MAX_PLOT_DURATION_SECONDS) in answer["message"]
