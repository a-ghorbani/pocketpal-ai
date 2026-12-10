# Local API server

PocketPal can serve the loaded model over an OpenAI-compatible HTTP API. By default only apps on the same device can reach it (`127.0.0.1`); turn on **Allow other devices on the network** to serve other devices too. This page lists what the server accepts. The code lives in `src/services/localApiServer/`.

## Endpoints

| Method | Path | |
|---|---|---|
| `GET` | `/v1/models` | The loaded model. |
| `POST` | `/v1/chat/completions` | Chat completion, streamed or not. |

Any other path returns `404`, and a wrong method returns `405`.

## Authentication

If you set an API key, send it as `Authorization: Bearer <key>`. A missing or wrong key returns `401`. Use a long random key: a web page can try keys as fast as the server answers.

## Web apps

Browsers send an `Origin` header with requests from web pages. Until you turn on **Allow web apps** (off by default; turn the server off to change it), every such request is refused with `403` and code `web_apps_off`. Apps and scripts, which send no `Origin`, are not affected.

With **Allow web apps** on, web pages are treated like any other client:

- With an API key set, they need the key.
- With no key, any website you open can use the model while the server runs.

CORS preflight (`OPTIONS`) requests are answered without the key, and every response to a web page carries `Access-Control-Allow-Origin: *`.

Whether a page can reach the server also depends on the browser:

| Page | Result |
|---|---|
| A page served over plain `http://` from another device on your network, or from the Android phone running the server | Works. |
| An `https://` website in Chrome (Android or desktop) | Works after you allow Chrome's local network prompt. |
| A public `http://` website in Chrome | Blocked by Chrome. |
| An `https://` website in Safari or any iPhone browser | Blocked as mixed content. |
| An `https://` website in Firefox calling a network address | Likely blocked. |

On iPhone, iOS pauses the server a few seconds after PocketPal leaves the screen, so a browser on the same iPhone can't reach it. Open the page on another device on your network.

On Android, a browser in front of PocketPal can use the server only while the model stays loaded: turn off **Auto Offload/Load** (Settings), or requests get `503` `no_model`.

A website can also block local addresses itself (its Content Security Policy), whatever the server sends.

## Chat completion request

| Field | Notes |
|---|---|
| `messages` | Required, non-empty. Roles `system`, `user` and `assistant`. Content is a string or an array of `text` parts. |
| `max_tokens` / `max_completion_tokens` | Default 1024, capped at 2048. |
| `stream` | `true` streams server-sent events. |
| `stream_options.include_usage` | Adds token usage to the stream. |
| `stop` | A string or an array of strings, added to the model's own stop words. |
| `temperature`, `top_p`, `top_k`, `min_p`, `seed` | Sampling. |
| `frequency_penalty`, `presence_penalty`, `repeat_penalty` | Penalties. |
| `response_format` | Passed through to the model. |
| `chat_template_kwargs.enable_thinking` | JSON `true` or `false` turns reasoning on or off for this request. A string such as `"false"` is ignored. |

Sampling, penalty and thinking fields you leave out use the app's **Chat Generation Settings (Preset)**, not the settings of the chat you have open, so toggling thinking in an open chat does not change what the API does. `max_tokens` and `stop` don't come from the Preset: left out, they mean 1024 tokens and only the stop words in the model's settings. To control thinking per request, send `chat_template_kwargs`:

```json
{
  "messages": [{"role": "user", "content": "Reply with exactly: ok"}],
  "max_tokens": 64,
  "chat_template_kwargs": {"enable_thinking": false}
}
```

With thinking on, reasoning counts against `max_tokens` and is returned in `reasoning_content`, separate from `content`. If reasoning uses the whole budget, `finish_reason` is `"length"` and `content` can be empty.

## Not supported

These are rejected with `400` instead of being silently ignored:

- `tools`, or a `tool_choice` other than `none`
- image, audio or any other non-text content parts
- `n` other than 1
- `logprobs: true`
