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

On a screen, walk with W A S D or the arrow keys, hold Shift to run, and drag to look. Press Enter to type a request, and Escape to go back to walking.

After each request, the page shows the tokens it used, about what it cost, and the total since the page was opened. Click that line for every request. Costs use list prices kept in `shared/usage.ts`; if another model took over a declined request, both are counted, so the figure can be slightly high. The claude.ai preview gets no real counts, so it shows rough estimates and no cost.

`npm start` runs the server for this computer only.

While you are in VR the microphone stays open, and the browser's own speech recognition may send audio to its maker (Apple, for Safari). Only the words around a pinch are sent to Claude.

## Settings

| Variable | Meaning | Default |
| --- | --- | --- |
| `WORLD_MODEL` | Claude model | `claude-opus-5-6` |
| `WORLD_EFFORT` | `low` to `max`. Higher is slower | `low` |
| `PORT` | Server port | `8787` |
| `PASSCODE` | The part of the link after `#` | new each start |

## How it fits together

- `shared/` has the saved world format, the allowed changes and Claude's instructions. It knows nothing about browsers, so an app can reuse it.
- `server/` holds the Claude credentials and streams changes back as they are written.
- `web/` draws the world and handles voice and pointing.

Claude can only send the changes listed in `shared/world.ts`. It never sends code to run.

## Checks

```sh
npm test                                         # world format and server
npm run build && npm run test:browser            # page, headset and looks, needs Chrome (set CHROME to its path)
npm run build:preview && npm run test:preview    # the claude.ai version
```

The tests use hand-written stand-ins for Claude's replies.
