from __future__ import annotations

import os
from collections.abc import Mapping, Sequence
from uuid import UUID

from kairo_harness.config import ModelConfig
from kairo_harness.domain import ToolSpec
from kairo_harness.errors import ConfigError
from kairo_harness.providers.anthropic import AnthropicProvider
from kairo_harness.providers.base import ModelProvider
from kairo_harness.providers.gemini import GeminiProvider
from kairo_harness.providers.ollama import OllamaProvider
from kairo_harness.providers.openai import OpenAIProvider
from kairo_harness.providers.settings import ProviderSettings

_PROVIDER_API_KEY_ENV = {
    "anthropic": "ANTHROPIC_API_KEY",
    "gemini": "GEMINI_API_KEY",
    "openai": "OPENAI_API_KEY",
    "ollama": "",
}
_PROVIDER_BASE_URL_ENV = {
    "anthropic": "KAIRO_ANTHROPIC_BASE_URL",
    "gemini": "KAIRO_GEMINI_BASE_URL",
    "openai": "KAIRO_OPENAI_BASE_URL",
    "ollama": "KAIRO_OLLAMA_BASE_URL",
}


class ProviderRegistry:
    def __init__(self, providers: Mapping[str, ModelProvider]) -> None:
        self._providers: dict[str, ModelProvider] = {}
        for name, provider in providers.items():
            if provider.name != name:
                raise ConfigError(
                    "Provider name does not match registry key",
                    code="provider.invalid_registration",
                    details={"configured": name, "provided": provider.name},
                )
            self._providers[name] = provider

    @classmethod
    def from_settings(
        cls,
        settings: ProviderSettings,
        *,
        environ: Mapping[str, str] | None = None,
    ) -> ProviderRegistry:
        providers: dict[str, ModelProvider] = {}
        if settings.gemini is not None:
            providers["gemini"] = GeminiProvider(settings.gemini, environ=environ)
        if settings.anthropic is not None:
            providers["anthropic"] = AnthropicProvider(settings.anthropic, environ=environ)
        if settings.openai is not None:
            providers["openai"] = OpenAIProvider(settings.openai, environ=environ)
        if settings.ollama is not None:
            providers["ollama"] = OllamaProvider(settings.ollama)
        return cls(providers)

    @classmethod
    def from_connection(
        cls,
        provider: str,
        connection_id: UUID | None,
        environ: Mapping[str, str] | None = None,
    ) -> ProviderRegistry | None:
        if connection_id is None:
            return None
        env = dict(os.environ if environ is None else environ)
        prefix = f"KAIRO_PROVIDER_{connection_id.hex.upper()}_"
        scoped_key = env.get(f"{prefix}API_KEY")
        scoped_base_url = env.get(f"{prefix}BASE_URL")
        if scoped_key is None and scoped_base_url is None:
            return None
        api_key_var = _PROVIDER_API_KEY_ENV.get(provider)
        if api_key_var:
            if scoped_key is not None:
                env[f"KAIRO_{provider.upper()}_API_KEY_ENV"] = f"{prefix}API_KEY"
                env[f"{prefix}API_KEY"] = scoped_key
            else:
                env.pop(api_key_var, None)
                if provider == "gemini":
                    env.pop("GOOGLE_API_KEY", None)
        base_url_var = _PROVIDER_BASE_URL_ENV.get(provider)
        if scoped_base_url is not None:
            if base_url_var:
                env[base_url_var] = scoped_base_url
        elif base_url_var:
            env.pop(base_url_var, None)
        resolved = ProviderSettings.from_env(env)
        settings = ProviderSettings(**{provider: getattr(resolved, provider, None)})
        registry = cls.from_settings(settings, environ=env)
        return registry if provider in registry.names else None

    @property
    def names(self) -> tuple[str, ...]:
        return tuple(self._providers)

    def get(self, name: str) -> ModelProvider:
        provider = self._providers.get(name)
        if provider is None:
            raise ConfigError(
                "Provider is not configured",
                code="provider.not_configured",
                details={"provider": name},
            )
        return provider

    def select(
        self,
        config: ModelConfig,
        *,
        tools: Sequence[ToolSpec] = (),
    ) -> ModelProvider:
        provider = self.get(config.provider)
        provider.require_capabilities(
            config.model,
            streaming=config.stream_responses,
            tool_calls=bool(tools),
        )
        return provider

    async def aclose(self) -> None:
        for provider in self._providers.values():
            close = getattr(provider, "aclose", None)
            if close is None:
                continue
            result = close()
            if hasattr(result, "__await__"):
                await result
