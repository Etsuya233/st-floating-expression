# Floating Expression

A [SillyTavern](https://github.com/SillyTavern/SillyTavern) extension that detects expression labels in chat messages and renders matching sprite images in a configurable floating container.

## Features

- **Expression Detection** — Supports two detection modes:
  - **Regex Pattern** — Customizable regex with capture group (default: `[expression：label]`)
  - **HTML Tag** — Detects `<expression>label</expression>` style tags
- **Three Display Modes**
  - **Window** — Draggable floating window with adjustable size, background, opacity, and z-index
  - **Fullscreen** — Full-viewport sprite behind the chat, with an optional visual novel fade
  - **Custom** — User-defined HTML template + CSS with `{{imageSrc}}` and `{{label}}` variables
- **Manual Placement** — In Fullscreen mode, pick the **Manual** image fit to adjust the sprite's scale, offset, and rotation with sliders or directly on screen
- **Motion Parallax** — Fullscreen supports device motion and mouse controls. The sprite glides as it moves and eases back to centre when the device is held still
- **Breathing** — An idle breath for the sprite in Window and Fullscreen modes
- **Sensor Permission Prompt** — Checks for an existing sensor grant when opening a chat and offers a clickable notification when the browser still needs your approval
- **Sprite Resolution** — Automatically matches expression labels to character sprite images with exact and prefix-based fuzzy matching
- **Crossfade Animation** — Smooth transitions between expression changes
- **Click-to-Toggle Opacity** — Click the window to toggle between normal and reduced opacity
- **Mobile Support** — Responsive layout with touch drag support, handles SillyTavern's mobile CSS transform quirks
- **Tag Hiding** — Copy a generated regex to use with SillyTavern's Regex extension for hiding expression tags from displayed messages
- **Fallback Expression** — Configurable fallback when detection fails

## Installation

1. Open SillyTavern and go to **Extensions** → **Install Extension**
2. Paste the repository URL:
   ```
   https://github.com/Etsuya233/st-floating-expression
   ```
3. Click **Install** and reload the page

## Usage

1. Enable the extension in **Extensions** → **Floating Expression**
2. Use your character's existing **sprite images** or select a registered sprite pack
3. Configure your AI's system prompt or jailbreak to include expression labels in its responses, for example:
   ```
   [expression：joy]
   ```
4. The matching sprite will appear in the floating container

### Settings Layout

Use the tabs below the extension switch to configure expression sprites or scene
backgrounds. The sprite tab starts with the sprite pack and display mode controls,
followed by the cards for that mode, then **Motion**. **Detection & tags**
is collapsed at the bottom. Tuning options live inside each card's disclosure,
so the common controls stay visible without opening anything. A status badge on
each effect card shows whether it is active, waiting, or blocked, and reset
actions sit quietly beside the card title.

### Sprite packs

In **Expression sprites**, enter the name of an existing folder under
SillyTavern's `characters/` directory. For example, enter `alice-v4` for
`characters/alice-v4/`. Once added, the pack is available in the **Sprite pack
for this chat** dropdown, the collapsible **Pack thumbnails** gallery, and the
**Floating Expression** entry in the Extensions wand.

Choosing a pack remembers it for the current chat and rechecks the latest reply
for an expression. Select **Follow chat character** to use the character's
regular sprite folder or its configured Sprites override.

### Follow reading position

Enable **Follow reading position** under **Expression sprites** to show one
sprite at a time as you scroll forward or back. **Reading line** defaults to
40% from the top of the visible chat. Choose a **Granularity**:

- **Text position** (default) follows the last marked paragraph to cross
  the line. At the bottom, it shows the last marked paragraph.
- **Message** starts with the first expression when an assistant message
  reaches the line, or the latest assistant message at the bottom. Expressions
  play in order every **Switch interval** seconds (default 3, minimum 0.5).
  The last expression stays visible unless you enable **Loop expressions**.
  Scrolling within the message keeps playback going. Returning to a previous
  message restarts it. Untagged replies hold the preceding final expression.

In Fullscreen, enabled **Scene backgrounds** follow the same reading line.
With **Message**, the last valid scene in a reply appears with its first
expression and stays in place while expressions play or loop. With **Text
position**, put each scene tag before the paragraph where the location changes.
Adjacent scene and expression tags take effect together. A scene change alone
keeps the current expression, and a new expression keeps the current scene.

Both modes also accept tags at the end of a reply, in either order. For example,
this reply shows the classroom and 小雪 together as soon as it reaches the line.

```text
「早上好呀！」
<expression>小雪|joy</expression>
[scene:classroom-day.webp]
```

You can keep a single scene tag at the end while placing expression tags
throughout the reply. Turn off **Follow reading position** to return to the
latest scene in the chat.

Window and Fullscreen fade between sprites over 250 ms. Custom mode
updates the template immediately.

1. Register each character's sprite pack under **Sprite packs**.
2. Choose **Sprite pack for this chat** or leave **Follow chat character** selected.
   For additional speakers, open **Character names**, tap **Add character**,
   enter names and aliases (e.g. `小雪, Yuki`), and choose
   a pack for each. These settings apply across chats.
3. Ask the model to place an expression tag before each change of speaker or mood.
   Use the sprite labels from each character's pack. For example,

```text
<expression>小雪|joy</expression>
「早上好呀！」

<expression>千夏|surprise</expression>
「你们两个认识吗？」

<expression>joy</expression>
「哦，原来如此。」
```

Here the third paragraph switches back to the chat's sprite pack with joy.
To keep 千夏, repeat her name in the tag: `<expression>千夏|joy</expression>`.
Untagged paragraphs keep the previous sprite. Reading mode uses these fixed
tags. Turn it off to resume your regular **Detection & tags** settings.

Names match aliases first, then registered pack names, ignoring case. A label
alone always uses the chat's sprite pack, even after a named tag. Unknown names
hide the sprite. A missing expression tries **Fallback expression** in the
same pack. When switching chats, the new chat's history determines the speaker.

If tags appear in the text, tap **Copy reading tag regex** and paste the pattern
into a SillyTavern Regex script for **AI Output**. Leave **Replace With** empty
and enable **Display Only** so the original message retains the tags.
For inline tags, keep recognizable text after each tag group. The extension
finds that text in the rendered message to measure its position. Image-only paragraphs or scripts
that rewrite the entire paragraph may prevent a match.

### Scene backgrounds

Open **Scene backgrounds** in the extension settings to bind a SillyTavern
background folder to the current chat. Create the folder and manage its images
in SillyTavern's **Backgrounds → Global** tab. The extension uses the original
filenames, so names like `classroom-day.webp` help the model pick a location.

Enable scene backgrounds and switch to **Fullscreen**. When generating a reply,
the model receives the current folder's filenames and a scene tag example.
A reply containing `[scene:classroom-day.webp]` changes the background. Replies
without a scene change keep the previous location. Reopening the chat or
switching a swipe restores the scene from the selected conversation history.

The background rule is shared across chats and can use a regex capture group
or an HTML tag. Use the rule tester to check a sample reply against the chosen
folder. A filename without its extension also works when it identifies exactly
one image in that folder.

Expand **Background thumbnails** to preview images in the selected folder.
The folder selector and **End preview** are available while the gallery is collapsed.

### Fullscreen Chat Appearance

While a chat is open in **Fullscreen**, open the Extensions wand and select
**Floating Expression** to show or hide the character, scene background, and chat
messages. Hidden layers keep following the conversation. **Chat messages** hides
the messages, chat tint, and blur behind the messages while keeping the toolbar
and composer available. Turn **Chat messages** back on to restore the chat
appearance and return to your reading position.
These choices apply across all chats and characters. Floating Expression saves
them and restores them when you reload the page or return to Fullscreen.

Select **Fullscreen** in the display mode switch. The sprite sits behind the
native chat. Enable **Chat fade (visual novel)** in the **Scene & chat** card to
have the chat surface fade in over the scene. The fade starts halfway through
the available chat area by default and spans 10% of that area. On phones you can
set a separate starting point. Messages begin below the fade and soften as they
scroll past the top edge. Set **Fade length** to 0% for a sharp edge at the
chosen starting point.

Open **Tint & blur** in the same card for the chat surface settings. Blank fields
follow the active theme, and a blank **Chat blur** also follows SillyTavern's
Fast UI setting. **Background and sprite** blurs the scene behind messages.
**Background only** keeps the sprite sharp. **None** turns off blur behind the
messages and composer while preserving the chat tint and the theme's blur
elsewhere.

### Sprite Placement

The two chat layouts share image fit, opacity and placement by default.
With chat fade enabled, set **Sprite profile** to **Separate for faded chat**
in the **Scene & chat** card to keep a different composition for the faded
layout. The **Fullscreen sprite** card then shows **Faded layout** so you know
which composition its controls are editing. Motion parallax is shared.

1. Select **Fullscreen** as the display mode and set **Image fit** to **Manual (size / position / rotation)**
2. Either drag the sliders in the **Fullscreen sprite** card, or click **Adjust on screen** and work directly on the sprite:
   - drag inside the dashed frame to move it
   - drag a corner handle to scale it
   - drag the round handle above the frame to rotate it
3. Click **Done** or press **Esc** to finish. SillyTavern's side panels are hidden while adjusting and come back afterwards.

### Motion Parallax

The sprite can slide and lean a little as you move, which reads as a shallow
3D effect on top of the flat sprite image. The slide carries the movement: the
whole image travels across the screen, and the lean rides on top of it as a
small tilt. The movement also has weight, because the sprite is dragged along
by a spring rather than pinned to the reading — it sets off a touch late,
coasts on after the device stops, and settles instead of stopping dead.

An active **Scene background** slides in the same direction as the sprite.
**Background drift** ranges from `0×` to `4×` the sprite's parallax slide and
defaults to `1.20×`. It includes the effect of **Edge zoom**. Higher values crop
the scene more to keep it filling the screen while it moves. This setting
applies to scene images selected by a tag or previewed in
the extension's **Scene backgrounds** tab.

1. Select **Fullscreen** as the display mode
2. Turn on **Parallax** under **Motion**
3. Grant sensor access if prompted. The notification appears at most once per
   page load, and **Grant access** next to the status is also available. Hold the
   device normally. The first reading sets the neutral pose. Tap **Recenter** to
   set it again immediately.

**Input** — `Auto` uses the sensors on touch devices and the mouse pointer on
desktop, where there is no gyroscope to read. The pointer source follows the
mouse across the viewport and ignores touch input, so scrolling the chat does
not shake the sprite.

**Requirements** — Browsers only expose the sensors in a secure context, so
the page has to be served over HTTPS (or opened on `localhost`). SillyTavern
can do this with `ssl.enabled` in `config.yaml`, or by running behind a
reverse proxy. On iOS Safari, the extension uses any permission the browser
still has for the site. When the browser needs to ask for access, clicking the
notification or **Grant access** opens its permission dialog. The panel reports
when access is blocked.

**Carrying the device** — The sprite hangs on the screen like a weight. Moving
the phone to one side leaves the sprite behind, and it swings back once the
phone stops. A gentle move is worth about half the slide, and a firm one
reaches the whole of it. It works with the device held at any angle, lying flat
on a table included, and it needs `Device motion`, the same permission the rest
of the effect uses. The mouse has no such dimension: the pointer source maps
its position, so the sprite simply goes where the cursor goes.

**Turning the device** — Parallax moves and tilts the sprite as a single image.
With full orientation readings, turning around the vertical edge of the
display moves the sprite sideways, including when the phone is resting on
that edge. Turning around the horizontal edge moves it up or down. The
effect falls back to gravity readings when heading is unavailable.
**Turn inertia** adds a short kick during fast turns.

**Recentring** — On by default. Once the posture has been steady for
**Recenter after**, that posture becomes the new centre and the sprite eases
back to the middle instead of staying parked where your hand stopped.
**Return time** is the time constant of that return, and **Movement threshold**
is how far the device may drift before it counts as movement again, which is
also what keeps sensor noise from resetting the timer. Turn the option off if
you want to hold a lean indefinitely. Recentring only applies to the sensor
source; the pointer source maps the absolute mouse position, so it stays put.

**Tuning** — `Intensity`, `Max drift`, `Max rotation` and `Glide` cover most
of it. `Max drift` sets the slide distance as a percent of the viewport's
shorter side for motion input. The pointer uses each axis's viewport dimension.
`Max rotation` is how far the image leans while it slides. `Glide` is the
inertia: the sprite gathers speed behind the device, carries on after it
stops, and coasts a little past the target. A longer `Max drift` makes the
movement easier to see. The defaults (`Smoothing` 0.06, `Glide` 0.7 and
`Max drift` 8 percent) settle to within about 5 percent of the target in
roughly a second after a sudden change in the target.

**Advanced tuning** holds the saturation distance (`Full effect at`), the
`Dead zone` around the neutral pose, `Smoothing`, the `Perspective` distance,
`Edge zoom`, axis inversion and the swap. `Smoothing` sets how closely the
sprite tracks the device: lower values trail further behind and therefore
glide longer. `Edge zoom` is the margin that keeps the slide from uncovering
an edge, and it has to grow with `Max drift` and `Intensity`. If the sprite
leans the wrong way for the way you hold the device, the two invert checkboxes
fix that without any other change. When using gravity alone, the tilt fades
while the device lies nearly flat. The reset
icon in the **Parallax** card header puts every parallax value back to its
default after a confirmation.

**Motion diagnostics · experimental focus test** records up to 30 seconds on demand.
Tap **Focus test · 30 s**, tilt the device, open Characters and close it with
the same icon. Keep tilting without touching the screen for seven seconds,
then tap the chat. Three seconds after a touch closes Characters or Extensions,
the test blurs that button if it still has focus. Look for `blur-characters`
and `after-focus-none-hover-characters`. Compare the frame rate before blur,
after blur and after the tap. Stopping the recording cancels the test.
Return to the same section and tap **Copy report**. On plain HTTP this
copies the selected text. If the WebView blocks copying, long-press the
selected report and choose **Copy**. Each row shows
elapsed time, sample length, browser frame callbacks, the 95th percentile
and longest callback intervals, sensor event counts, parallax frames and the input source.
Event times are milliseconds from the start. Look for drawer open and close,
transition end or cancellation, focus and hover changes, pause and resume.
Panel names use fixed categories. A paused or settled spring
can report zero parallax frames. The report stays on this page and contains
no chat text or sensor values. Recording itself requests animation frames,
so leave it off for idle power tests.

### Breathing

In Window and Fullscreen modes, the sprite swells as it takes a
breath, lifts a little on the way in, and settles back.
Nothing about it follows the chat, so it keeps moving while the model is quiet.
Idle breathing redraws at up to 15 frames per second. Parallax still follows
motion independently. Both effects and reading playback pause while the tab
is hidden, the STE Phone dialog is open, or STE Memory covers a narrow screen
(under 768 CSS pixels). They resume when the chat is visible again.

1. Turn on **Breathing** under **Motion**
2. Set **Rate** (breaths per minute — 12 is a calm resting rate) and **Depth**
   (how much the sprite swells, as a percent of its size). **Rise** (how far it
   lifts, as a percent of its height) is under **Fine tuning**.

**The shape of a breath** — breathing in takes less of the cycle than breathing
out, and the curve flattens as it reaches each end, so the sprite dwells at the
top and at the bottom of a breath instead of turning on the spot. The swell only
ever grows the sprite: shrinking it below the size it was given would open a gap
along the edge in fullscreen, where the image is scaled to cover the viewport.

**Variation** — at 0 every breath is identical and the rhythm is metronomic.
Raise it and each breath runs a little longer or shorter than the last while the
swell wanders slowly between deep and shallow, so the motion never falls into an
exact loop. The defaults are gentle on purpose: an idle breath reads as alive
while it is barely noticeable.

**When it runs** — only while a sprite is actually on screen, so nothing is
animated behind a hidden sprite. It pauses while the on-screen placement editor
is open, since the editor measures the sprite as you placed it, and it does not
apply in Custom HTML mode, where the sprite image is replaced by your own
template. Like the motion parallax, the system's reduce-motion preference holds
it back; **Breathe even with reduced motion** under **Fine tuning** is there if
you want it anyway.

### Hiding Expression Tags

To hide expression tags from the displayed message:

1. Open **Detection & tags** and click **Copy hide-tag regex**
2. Go to **Extensions** → **Regex** and create a new script
3. Paste the copied regex as the **Find Regex**
4. Leave **Replace With** empty
5. Enable **AI Output** placement

## Reasoning Text

Models that emit chain-of-thought often mention the tag while thinking
("按照要求生成`<expression>`标签…"). Detection collects every tag in the
message and ranks the candidates:

1. a tag whose content is single-line and markup-free beats a loose one
2. **the tag that appears later wins** — reasoning comes first, the answer last
3. **shorter content wins** — a match that spilled across lines swallowed body prose

Multi-line tags (`<expression>\nhappy\n</expression>`) still match, because
the whitespace around the label is ignored.

## Tests

Expression detection, sprite pack rendering, breathing and scene background matching have
dependency-free regression suites:

```
node test-detection.mjs
node test-breathing.mjs
node --test test-sprite-packs.mjs
node --test test-scene-background.mjs
node --test test-reading*.mjs
node --test test-parallax.mjs
node --test test-motion-rendering.mjs
node --test test-motion-diagnostics.mjs
```

## Requirements

- SillyTavern 1.12.0+
- Character sprite images for expression rendering
- SillyTavern's global background folders for scene switching

## License

MIT
