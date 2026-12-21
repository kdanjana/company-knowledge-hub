"""Thin wrapper around AWS Bedrock (boto3 `bedrock-runtime`).

- `embed()`           -> one embedding vector (Amazon Titan or Cohere embedding models)
- `converse()`        -> one chat call through the model-agnostic Converse API (supports tool use)
- `converse_stream()` -> same, but yields the answer piece by piece (used by the chat)

Credentials: only the access keys from .env (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY,
plus AWS_SESSION_TOKEN for temporary keys). AWS CLI profiles are not used.

Throttling: boto3's "adaptive" retry mode waits and retries automatically when
Bedrock returns ThrottlingException, so one slow-down does not fail a whole run.
"""
from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass, field
from typing import Any, Iterator

import boto3
from botocore.config import Config as BotoConfig

from .config import Config


import socket

import threading 
import logging

logger = logging.getLogger(__name__)

class BedrockError(Exception):
    pass


@dataclass
class ChatResult:
    text: str
    content: list[dict[str, Any]] = field(default_factory=list)  # raw content blocks (text / toolUse)
    stop_reason: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    latency_ms: int = 0


class BedrockClient:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        if not cfg.aws_access_key_id or not cfg.aws_secret_access_key:
            raise BedrockError("AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY missing in .env")

        self.runtime = boto3.client(
            "bedrock-runtime",
            region_name=cfg.aws_region,
            aws_access_key_id=cfg.aws_access_key_id,
            aws_secret_access_key=cfg.aws_secret_access_key,
            aws_session_token=cfg.aws_session_token or None,
            config=BotoConfig(retries={"max_attempts": 8, "mode": "adaptive"}, read_timeout=120),
        )

        logger.info(
            "bedrock client created",
            extra={"fields": {"pid": os.getpid(), "host": socket.gethostname()}},
        )

    # ---------- embeddings ----------
    def embed(self, text: str) -> list[float]:
        """Convert text into an embedding vector using Amazon Titan on Bedrock.

                The vector represents the meaning of the text. Document chunks are stored
                as vectors in pgvector, and a user's question is embedded the same way so
                the closest passages can be found by similarity search.

                Args:
                    text: The text to embed (a document chunk or a user's question).

                Returns:
                    A list of floats whose length equals EMBED_DIM (1024 for Titan v2).

                Raises:
                    BedrockError: If EMBED_MODEL_ID is not set, or if the model returns a
                        vector whose length does not match EMBED_DIM.
                    botocore.exceptions.ClientError: If the Bedrock call itself fails
                        (invalid model ID, no model access, throttling, etc.).

                Notes:
                    For Titan v2 models, the request asks for `dimensions=EMBED_DIM` and
                    `normalize=True`, so vectors have a fixed size and unit length.
                    Each call is a paid Bedrock request.
        """

        model = self.cfg.embed_model_id
        if not model:
            raise BedrockError("EMBED_MODEL_ID is not set in .env")

         # Amazon Titan text embeddings
        body = {"inputText": text}
        if "v2" in model:
            body.update({"dimensions": self.cfg.embed_dim, "normalize": True})

        print("33333333 payload send to embeding model is ", body)

        response = self.runtime.invoke_model(
            modelId=model,
            body=json.dumps(body),
            contentType="application/json",
            accept="application/json",
        )
        payload = json.loads(response["body"].read())

        vector = payload["embedding"]
        if len(vector) != self.cfg.embed_dim:
            raise BedrockError(
                f"Embedding model returned {len(vector)} numbers but EMBED_DIM={self.cfg.embed_dim}. "
                "Set EMBED_DIM in .env to match the model."
            )
        return vector


    # ---------- chat ----------
    def _converse_kwargs(
        self,
        messages: list[dict[str, Any]],
        system: str | None,
        tools: list[dict[str, Any]] | None,
        max_tokens: int,
    ) -> dict[str, Any]:
        """Build the keyword arguments for Bedrock Converse / ConverseStream.

            Args:
                messages: Conversation turns in Bedrock format
                    ([{"role": ..., "content": [{"text": ...}]}]).
                system: Optional system prompt text.
                tools: Optional tool definitions (used by the investigator agent).
                max_tokens: Maximum number of tokens in the reply.

            Returns:
                A dict to pass as **kwargs to runtime.converse() or converse_stream().

            Raises:
                BedrockError: If CHAT_MODEL_ID is not set.
        """
        
        if not self.cfg.chat_model_id:
            raise BedrockError("CHAT_MODEL_ID is not set in .env")

        inference: dict[str, Any] = {"maxTokens": max_tokens}  #settings for how the model should generate its answe

        if self.cfg.chat_temperature is not None:
            inference["temperature"] = self.cfg.chat_temperature

        kwargs: dict[str, Any] = {
            "modelId": self.cfg.chat_model_id,
            "messages": messages,
            "inferenceConfig": inference,
        }
        if system:
            kwargs["system"] = [{"text": system}]
        if tools:
            kwargs["toolConfig"] = {"tools": tools}

        return kwargs


    def converse_stream(
        self,
        messages: list[dict[str, Any]],
        system: str | None = None,
        max_tokens: int = 1024,
    ) -> Iterator[dict[str, Any]]:
        """Stream a Claude reply from Bedrock ConverseStream, piece by piece.

            Sends the conversation to the chat model and yields events as Bedrock
            produces them, so the caller can show the answer as it is written.

            Args:
                messages: Conversation turns in Bedrock format
                    ([{"role": "user" | "assistant", "content": [{"text": ...}]}]).
                system: Optional system prompt text.
                max_tokens: Maximum number of tokens in the reply.

            Yields:
                {"type": "text", "text": str}: one piece of the answer, many times.
                {"type": "usage", "input_tokens": int, "output_tokens": int,
                "latency_ms": int}: exactly once, after the last text piece.

            Raises:
                BedrockError: If CHAT_MODEL_ID is not set, or if Bedrock reports an
                    error inside the stream (for example a throttling exception).
                botocore.exceptions.ClientError: If the call itself is rejected
                    (invalid model ID, no model access, use case form not submitted).

            Notes:
                This is a generator: nothing is sent to Bedrock until the caller
                starts iterating. The "usage" event is only yielded if the stream
                finishes normally. If the caller stops reading early, it is not
                produced.
                Each call is a paid Bedrock request.
            """

        kwargs = self._converse_kwargs(messages, system, None, max_tokens)
        start = time.monotonic()

        response = self.runtime.converse_stream(**kwargs)
        usage: dict[str, Any] = {}
        
        for event in response["stream"]:
            if "contentBlockDelta" in event:
                text = event["contentBlockDelta"].get("delta", {}).get("text")
                if text:
                    yield {"type": "text", "text": text}
            elif "metadata" in event:
                usage = event["metadata"].get("usage", {}) or {}
            else:
                for key, value in event.items():
                    if key.endswith("Exception"):
                        raise BedrockError(f"{key}: {value}")
        yield {
            "type": "usage",
            "input_tokens": usage.get("inputTokens", 0),
            "output_tokens": usage.get("outputTokens", 0),
            "latency_ms": int((time.monotonic() - start) * 1000),
        }


    def converse(
        self,
        messages: list[dict[str, Any]],
        system: str | None = None,
        tools: list[dict[str, Any]] | None = None,
        max_tokens: int = 1024,
    ) -> ChatResult:
        """Send a conversation to the chat model and return the complete reply.

            Non-streaming: waits until Bedrock has finished, then returns everything
            at once. Used where the full answer is needed before continuing (the LLM
            judge, resolver and investigator agent).

            Args:
                messages: Conversation turns in Bedrock format
                    ([{"role": "user" | "assistant", "content": [...]}]).
                system: Optional system prompt text.
                tools: Optional tool definitions the model may call (used by the
                    investigator agent).
                max_tokens: Maximum number of tokens in the reply.

            Returns:
                ChatResult with:
                    text: all text blocks of the reply joined together.
                    content: the raw content blocks (needed to handle tool calls).
                    stop_reason: why the model stopped, e.g. "end_turn" or "tool_use".
                    input_tokens, output_tokens: token counts for cost tracking.
                    latency_ms: time the Bedrock call took.

            Raises:
                BedrockError: If CHAT_MODEL_ID is not set.
                botocore.exceptions.ClientError: If the call is rejected (invalid
                    model ID, no model access, throttling, etc.).

            Notes:
                Each call is a paid Bedrock request.
        """
       
        kwargs = self._converse_kwargs(messages, system, tools, max_tokens)
        start = time.monotonic()
       
        response = self.runtime.converse(**kwargs)
        latency_ms = int((time.monotonic() - start) * 1000)

        content = response.get("output", {}).get("message", {}).get("content", [])
        text = "".join(block.get("text", "") for block in content)
        usage = response.get("usage", {})
       
        return ChatResult(
            text=text,
            content=content,
            stop_reason=response.get("stopReason", ""),
            input_tokens=usage.get("inputTokens", 0),
            output_tokens=usage.get("outputTokens", 0),
            latency_ms=latency_ms,
        )


    # ---------- cost ----------
    def cost(self, input_tokens: int, output_tokens: int) -> float:
        return round(
            input_tokens / 1000 * self.cfg.price_input_per_1k + output_tokens / 1000 * self.cfg.price_output_per_1k,
            6,
        )




_client = None
_client_lock = threading.Lock()


def get_bedrock_client(cfg: Config) -> BedrockClient:
    """One client per process, created on first use."""
    global _client
    if _client is None:
        with _client_lock:
            if _client is None:
                _client = BedrockClient(cfg)
    return _client