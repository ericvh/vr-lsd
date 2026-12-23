# VR LSD

Stand in an empty world, say what should be there, and Claude builds it around you. It runs in the browser and is made for Apple Vision Pro first, using WebXR so the same page can also open on Meta Quest and Steam Frame.

## Try it on a headset

You need Node 22.18 or later, `cloudflared` (on a Mac: `brew install cloudflared`), and a Claude sign-in or key.

```sh
npm install
npm run build
ant auth login    # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
npm run headset
```

Open the "On the headset" link in the headset's browser, press **Enter in VR** and allow the microphone. Look at a spot, pinch and hold, say what should be there, and let go. Afterwards, open **Test notes** on the page to copy a log of what worked.

The link goes through a temporary public address, because headsets only allow immersive pages over https. Anyone with the full link can spend your Claude credit until you stop the server with Ctrl+C.

Each new thing appears first as a wireframe sketch, fills in with its main shapes, then gains detail. **Look** sets how finished things are drawn: wireframe, cartoon or realistic. In VR, ask for it out loud, for example "make it look realistic".

Things are built from basic shapes, plus outlines spun into rounds (vases, domes), bent tubes (branches, handles) and flat shapes with holes (walls with windows, gears). All of them are saved as plain data, so worlds and view-only copies stay small.

On a screen, walk with W A S D or the arrow keys, hold Shift to run, and drag to look. Press Enter to type a request, and Escape to go back to walking.

After each request, the page shows the tokens it used, about what it cost, and the total since the page was opened. Click that line for every request. Costs use list prices kept in `shared/usage.ts`; if another model took over a declined request, both are counted, so the figure can be slightly high. The claude.ai preview gets no real counts, so it shows rough estimates and no cost.

`npm start` runs the server for this computer only.

## Detailed models from Blender

This is optional. With a Blender server of your own, a standout tree, rock or mountain first appears in simple shapes, then turns into a detailed model a few seconds later. Without one, or while it is off, everything still works and stays in simple shapes. Everyone who uses the app can connect their own.

The headset connects straight to that computer over your own network. There is no tunnel and nothing is open to the internet.

1. On the computer, install [Blender](https://www.blender.org) and Node 22.18 or later, then in this project's folder:

   ```sh
   npm install
   npm run blender
   ```

2. It prints an address, a key and the place of a certificate file. [Trust that file on the headset](#trust-the-computer-once), once, or [use a public name](#use-a-public-name-with-nothing-to-install-on-the-headset) and skip that.
3. In the app, press **Blender** at the top, enter the address and key, and press **Connect**. You can also paste the whole link as the address.

The address and key stay the same each time, so from then on just start `npm run blender` when you want it. The app looks for it when the page opens and about every 30 seconds after that.

If the address can't be found, the computer may not announce its `.local` name (Macs do; Linux needs Avahi), or a VPN may hide it. Start the server once with another name, such as `BLENDER_ADDRESS=my-computer.home npm run blender`, if your router gives it one. A fixed address like `192.168.1.20` works too. The server remembers it, and makes a new certificate that the headset has to trust. If the computer's firewall asks, allow Node to accept connections.

### Use a public name, with nothing to install on the headset

With a public name of your own, the server gets a normal certificate from [Let's Encrypt](https://letsencrypt.org) that every device already trusts. The name points to the computer's address on your home network, so there is still no tunnel, and nobody outside can connect.

1. Get a name. [FreeMyIP](https://freemyip.com) and [DuckDNS](https://www.duckdns.org) give free ones, each with a private token.
2. Install [lego](https://go-acme.github.io/lego/) 5 or later. On a Mac: `brew install lego`.
3. Set it up, then start the server again. It asks for the token without showing it.

   ```sh
   npm run blender:name -- my-blender.duckdns.org
   ```

From then on the server renews the certificate, and tells the free service when the computer's home address changes. The token is kept in `.vr-lsd/dns.env` in your home folder, readable only by you.

#### With a domain of your own

On Cloudflare:

1. Add an A record for the name with the computer's home address. Set it to **DNS only**, not proxied.
2. Make an [API token](https://dash.cloudflare.com/profile/api-tokens) for that one domain, with two permissions: Zone / DNS / Edit and Zone / Zone / Read.
3. Run `npm run blender:name -- blender.example.com --dns cloudflare` and paste the token when it asks.

For any other DNS service, add the record there, put what [lego asks for](https://go-acme.github.io/lego/dns/) in `.vr-lsd/dns.env`, and use the service's code in place of `cloudflare`.

#### With Tailscale or Headscale

If the computer and the headset are both in your own Tailscale or [Headscale](https://headscale.net) network, the name can lead there instead. That works away from home too, and your home address stays private.

1. Set it up with `--tailscale`. A free service is then only used to prove that the name is yours.

   ```sh
   npm run blender:name -- my-blender.freemyip.com --tailscale
   ```

2. Point the name at the Tailscale address that the setup prints. With a domain of your own, use that address in its A record. With a free name, add a DNS record to your network instead: in Headscale that is one entry under [`dns.extra_records`](https://headscale.net/stable/ref/dns/).
3. Start the server again. It then also accepts devices from your Tailscale network.

#### Good to know

- The name appears in public lists of certificates. Without `--tailscale`, anyone can also look up the home address behind it.
- FreeMyIP refused a home address when we tried, so use it with `--tailscale`. We have not tried DuckDNS.
- Some routers hide public names that point to home addresses. The setup warns you if yours does. Then use another DNS server on the headset, or the certificate below.

### Trust the computer once

This is only for a server without a public name.

Safari only lets the app's secure page talk to an https address that the headset trusts. So the server makes its own certificate, in `.vr-lsd/trust-this-computer.cer` in your home folder. On a Mac, `open -R ~/.vr-lsd/trust-this-computer.cer` shows it in Finder.

On Vision Pro:

1. Send that file to the headset, for example with AirDrop from the Mac. Don't use a copy that came from anyone else.
2. Open it, then install the profile in Settings, under General, then VPN & Device Management.
3. In Settings, go to General, About, Certificate Trust Settings, and turn on trust for "Blender on ..." ([Apple's instructions](https://support.apple.com/102390)).
4. To check, open the server's address in Safari. It should say "This is a Blender server" with no warning.

Trusting a root certificate is a real decision: whoever holds a root's private key can pose as any website to that headset. Here that key is used once, to sign one certificate for this computer's name, and is never saved. What is left can only stand for this computer. If you stop using Blender, remove the profile from the headset. The certificate lasts a bit over two years; then, or if the computer's name changes, the server makes a new one and says so.

Browsers based on Chrome 142 or later can do without the certificate: start with `npm run blender -- --plain`, enter the http address it prints, and allow access to the local network when the browser asks. The key and models then cross your network unencrypted.

### On a Mac: the sandbox, and starting by itself

On a Mac, Blender runs inside the system's own sandbox. It has no network, can't read anything under `/Users` or on other drives except this project's `blender` folder, and can write only to a temporary folder that is deleted after each model. The server stays outside, because it needs the network and your key. The rules are in `blender/sandbox.sb`. They are good against accidents, not against a determined attack, and Apple marks the command behind them (`sandbox-exec`) as deprecated. If it ever stops working, no models are made, rather than being made without it.

```sh
npm run blender:check              # tries to break each rule, then makes one of each model
npm run blender -- --at-login      # start now and at every login
npm run blender -- --not-at-login  # stop, and don't start again
```

Keep the project out of Desktop, Documents and Downloads, because macOS guards those from programs that start by themselves. The Mac has to be awake and logged in. After an update to the project, run `--at-login` again. On Windows and Linux there is no sandbox and no login start.

### On a server you host

If you have a computer with its own https address, run `node server/main.ts --blender` there. It listens on `127.0.0.1:8787` for a web server such as Caddy or nginx to pass requests to; set `PORT` or `HOST` to change that. Enter your https address and the key it prints. No certificate has to be trusted on the headset.

### What it can and can't do

- With `npm run blender`, only devices on the same network can connect (and those in your Tailscale network, if you set that up), and they need the key. On a network you share with strangers, stop it.
- `npm run headset` is separate: it still uses a temporary public address, for the whole app including your AI. If Blender is installed, that page is already connected to it.

The AI only picks a builder and its settings, such as a height or a color. It never sends code. The builders are in `blender/build.py`, the settings they take are in `shared/models.ts`, and Blender gets none of the server's keys. Models are not drawn in the wireframe look, or when all of them together pass 300,000 triangles. A view-only copy carries its models inside the file, at about 1.4 MB for each tree.

If Blender is somewhere unusual, set `BLENDER` to its full path.

## Choosing the AI

On a first visit the page walks you through connecting an AI: pick one, sign in or paste a key, test it, and choose a model. **Just look around** skips this. The **AI** button at the top opens the same steps later. The choice is for this browser only:

- **This page's server** uses the credentials the server was started with. It appears when you open the full link.
- **OpenRouter**, one account for many companies' models. You sign in on its site and come back connected, with no key to copy, so it is the easiest choice in a headset. Your requests pass through OpenRouter.
- **Claude, OpenAI or Gemini** with your own key. The page calls the service directly, so no server of ours is involved. The key is kept in this browser's storage, unencrypted, until you press **Remove key**. Untick **Remember on this device** to drop it when the tab closes. Use a separate key with a low spending limit. On Vision Pro, copy the key on a Mac or iPhone that uses the same Apple Account, then paste it in the headset.
- **My own server**, for any program that uses OpenAI's chat format, such as Ollama, LM Studio, vLLM or llama.cpp. It must allow requests from this page's address (for Ollama, set `OLLAMA_ORIGINS`), and it needs an https address, because Safari blocks plain http from a secure page.

For a model with no https address, run this project's server beside it instead, and the headset only talks to this server:

```sh
WORLD_API_URL=http://localhost:11434/v1 WORLD_MODEL=your-model npm run headset
```

Give a local model room to read the whole world. Ollama's default context is small, so set `OLLAMA_CONTEXT_LENGTH` to 16000 or more. Small models may ignore some instructions; changes that cannot be used are skipped.

## Share a world

**Share a copy** saves the world as it is now into one `.html` file. Whoever opens it can walk around and look, on a screen or in a headset, but can't change it. It needs no server, account or key. Later changes to your world don't reach copies you already made.

- On a computer, the file opens from disk or an attachment. In VR it has to be on an https address, and any host for plain files will do.
- In VR, pinch or pull the trigger and hold to walk the way you are looking.
- The copy holds the things in the world and their names, and none of what you said, your passcode or your credentials.
- View-only means nobody can edit it through the page. The world is still plain data in the file, so someone technical could take it out and build on their own version.

While you are in VR the microphone stays open, and the browser's own speech recognition may send audio to its maker (Apple, for Safari). Only the words around a pinch are sent to the AI.

## Put it online

`.github/workflows/pages.yml` publishes the built page to GitHub Pages each time `main` changes. Turn it on once under **Settings > Pages > Source: GitHub Actions**. A private repo needs a paid GitHub plan for this. The page is public even when the repo is private. It holds no keys, and the build stops if anything in it looks like one. Visitors enter their own.

## Settings

| Variable | Meaning | Default |
| --- | --- | --- |
| `WORLD_API_URL` | Use another AI through the server: the address of any service that uses OpenAI's chat format, ending before `/chat/completions` | Claude |
| `WORLD_API_KEY` | Its key, if it needs one | none |
| `WORLD_MODEL` | The model. Required with `WORLD_API_URL` | `claude-opus-5-6` |
| `WORLD_EFFORT` | `low` to `max`. Higher is slower | `low` |
| `PORT` | Server port | `8787` |
| `PASSCODE` | The part of the link after `#` | new each start |

## How it fits together

- `shared/` has the saved world format, the allowed changes, the instructions and the code that asks each AI. It knows nothing about browsers, so an app can reuse it.
- `server/` holds the server's credentials and streams changes back as they are written.
- `web/connect.ts` runs the setup steps and holds each person's own keys, and `web/signin.ts` signs in to OpenRouter. They never become part of the world.
- `web/` draws the world and handles voice and pointing.
- `web/viewer.ts` is the page inside a shared copy. It has no code for asking Claude, talking or editing, and its security policy makes the browser refuse every network request.

The AI can only send the changes listed in `shared/world.ts`. It never sends code to run.

## Checks

```sh
npm test                                         # world format and server
npm run build && npm run test:browser            # page, headset and looks, needs Chrome (set CHROME to its path)
npm run build && npm run test:viewer              # sharing a view-only copy
npm run build:preview && npm run test:preview    # the claude.ai version
```

The tests use hand-written stand-ins for the replies. Nothing here has run against a real model yet.
