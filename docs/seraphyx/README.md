# Seraphyx Offline

## Native iPhone

On a Mac with Xcode and CocoaPods:

```sh
git clone https://github.com/keneyboy665/pocketpal-ai.git
cd pocketpal-ai
git switch feature/seraphyx-offline
nvm use
yarn install --frozen-lockfile
cd ios && pod install && cd ..
yarn start
# In another terminal:
yarn ios
```

For a real iPhone, open the PocketPal Xcode workspace, select your device,
configure signing and run. Complete onboarding, download a multilingual
instruction-tuned GGUF that fits your phone, and load it in Models. Open
Seraphyx Offline from the drawer. Enable text-to-speech in PocketPal Settings
if needed, select “Use installed English system voice” (updates the shared
voice preference), then Test Voice. Auto Voice defaults to on. Chat and
Translate to English are separate modes; translation is model-dependent.

Disable Wi-Fi and mobile data after model and voice setup. Test chat, English
translation, playback, cancellation, leaving the screen and refusal of a
remote model. No assistant history is persisted by this screen. It uses the
existing local completion engine and generation lease, with no cloud fallback.
TTS uses installed English system voices not marked network-dependent; confirm
actual playback in airplane mode. Other upstream PocketPal features may still
have optional network activity. No hardware or server activation is automatic.

## Base44

Copy SeraphyxLocal.jsx to the trusted Base44 React frontend and import/render it
in a page. Do not create a Base44 function or cloud proxy for loopback.

1. On Android, turn off Auto Offload/Load, load a local model and keep
   **Allow other devices on the network** OFF.
2. Stop the local server, configure a strong random key (e.g.
   `openssl rand -hex 32`), enable Allow web apps, then start it.
3. Enter the port and key into the trusted frontend only. Allow Chrome's local
   network permission when prompted. Test Connection verifies anonymous
   requests receive 401 before sending credentials. Chat requests go only to
   127.0.0.1. Never save the key in storage, analytics, URL, logs or backend.
4. Turn the server off after use. Existing wildcard CORS means the key is
   essential. The browser cannot verify whether the server is also listening
   on LAN; never enable LAN or forward ports. Never use a public tunnel.
5. iOS suspends the server when PocketPal is backgrounded and HTTPS browsers
   may block mixed content. The page refuses iPhone/iPad connections; use
   native Seraphyx and manual copy/paste. A hosted page also requires initial
   internet access. Browser CSP/local network permission can prevent access.

The existing store-build entitlement checks remain unchanged. No paid cloud
AI service is added.

## RayNeo iO AI

Official compatibility guide: https://www.rayneo.com/blogs/news/rayneo-io-compatibility
Official developer platform: https://open.rayneo.com/
RayNeo AI companion app: https://apps.apple.com/us/app/rayneo-ai/id6757910500

iO pairs with the companion app via Bluetooth, supporting captions,
translation and display interactions. The developer platform advertises an iO
SDK. This does not establish that PocketPal can access the microphones,
camera, audio route or HUD directly. No Bluetooth, camera, firmware or HUD
code is added. Validate the documented SDK transport and developer mode on
actual iO firmware before implementing a hardware bridge.
