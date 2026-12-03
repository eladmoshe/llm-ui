# LLM UI (Static, Mobile First)

Single-file chat interface (`index.html`) designed to run on GitHub Pages.

## Features

- Mobile-first chat UX inspired by ChatGPT web flow
- Provider settings with API key input (currently `Grok (xAI)`)
- Dynamic model loading from API (`/v1/language-models` with `/v1/models` fallback)
- Streaming assistant responses (SSE from `/v1/chat/completions`)
- Clear run state indicators: `Running...` vs `Ready`
- Stop generation while streaming

## Run locally

Open `index.html` directly, or serve it:

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Then browse to `http://localhost:8000`.

## Test

With Google Chrome installed, run:

```bash
npm install --no-save --no-package-lock playwright
node --test tests/credentials.test.cjs
```

The test opens a temporary Chrome profile and intercepts provider requests.

## Deploy to GitHub Pages

1. Commit `index.html` (and this README) to your repo.
2. In GitHub repo settings, enable Pages from your branch (root folder).
3. Open the published URL.

## Security note

The API key stays in the open tab and is sent to the provider over HTTPS. Reloading or closing the tab clears it. If you used an older version, close any old tabs and reload online until Settings shows **Apply API key**. The updated app removes the old saved key when it opens. If you reused a persistent key on a shared device, rotate it with your provider.

Model preferences and the last 20 chats still use browser local storage. Clear chat history before leaving a shared device.

## Extending providers

Providers are defined in `/index.html` inside the `PROVIDERS` object and built via `createOpenAICompatibleProvider(...)`.
Add a new entry with:

- `id`
- `label`
- `baseUrl`
- `defaultModels`
- `preferredModelPrefix`

If a provider uses a different API shape, add a custom `listModels` and `streamChat` implementation.
