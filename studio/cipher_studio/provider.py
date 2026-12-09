"""Model settings shared by the Cipher Studio pages."""

import os

from langchain_ollama import ChatOllama
from langchain_openai import ChatOpenAI

OLLAMA_URL = "http://127.0.0.1:11434"
NVIDIA_URL = "https://integrate.api.nvidia.com/v1"


def nvidia_model(model: str, key: str | None):
    return ChatOpenAI(
        model=model, api_key=key or os.environ["NVIDIA_API_KEY"], base_url=NVIDIA_URL,
        timeout=120, max_retries=1,
        extra_body={"chat_template_kwargs": {"enable_thinking": False}},
    )


def ollama_model(model: str, base_url: str | None):
    return ChatOllama(
        model=model, base_url=base_url or OLLAMA_URL, temperature=0, num_ctx=8192,
        reasoning=False, client_kwargs={"timeout": 120},
    )


def choose_model(page: str, openai_models: list[str]):
    import streamlit as st
    sidebar = st.sidebar
    current = st.session_state.get("studio_provider", "OpenAI")
    provider = sidebar.selectbox("Provider", ["OpenAI", "Ollama"], index=int(current == "Ollama"), key=f"{page}_provider")
    st.session_state["studio_provider"] = provider
    if provider == "Ollama":
        url = sidebar.text_input("Ollama base URL", st.session_state.get("ollama_base_url") or OLLAMA_URL, key=f"{page}_ollama_url").strip()
        model = sidebar.text_input("Ollama model", st.session_state.get("ollama_model") or "", key=f"{page}_ollama_model", placeholder="Use a model listed by ollama list").strip()
        st.session_state.update(ollama_base_url=url, ollama_model=model)
        return ollama_model(model, url) if model else None
    key = sidebar.text_input("OpenAI API key", st.session_state.get("OPENAI_API_KEY") or "", type="password", key=f"{page}_openai_key").strip()
    st.session_state["OPENAI_API_KEY"] = key
    model = sidebar.selectbox("Choose OpenAI model", openai_models, key=f"{page}_openai_model")
    return ChatOpenAI(model=model, api_key=key) if key else None
