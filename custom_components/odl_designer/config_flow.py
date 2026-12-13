"""Config flow: one entry, offered only beside a usable stock OpenDisplay integration."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from . import stock
from .const import DOMAIN, NAME


class OdlDesignerConfigFlow(ConfigFlow, domain=DOMAIN):
    """Activate the Visual Designer panel."""

    VERSION = 1

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Confirm activation, or abort when the stock integration is unusable."""
        if (problem := await stock.async_stock_problem(self.hass)) is not None:
            return self.async_abort(
                reason=problem.translation_key,
                description_placeholders={"problem": problem.problem},
            )
        if user_input is not None:
            return self.async_create_entry(title=NAME, data={})
        return self.async_show_form(step_id="user")
