# Capri's voice on the Linux desktop

Capri can speak her replies aloud. Speech is optional and off by default: text
chat works without any voice installed, and a voice failure is never reported as
a language-model failure.

## Choosing a voice

Pick a voice per language in **Settings → Language model → Voice models**: choose the
**Voice language**, then the **Voice model**, and press **Use this voice model**.

| Voice                              | Runs on            | Download | Languages            | Status on Linux                                        |
| ---------------------------------- | ------------------ | -------- | -------------------- | ------------------------------------------------------ |
| **Kokoro 82M · Heart**             | CPU                | ~205 MB  | English              | Works, about 2× real time on a 4-core laptop CPU       |
| **System voice · eSpeak NG**       | CPU                | none     | all speech languages | Works. Install `espeak-ng` with your package manager   |
| Capri · Chatterbox Turbo           | CUDA / ROCm or CPU | yes      | English              | Needs the voice lock recompiled for Linux (see README) |
| Capri · Chatterbox Multilingual v3 | CUDA / ROCm or CPU | yes      | many                 | Needs the multilingual lock recompiled for Linux       |
| Voice API (Settings → Voice API)   | remote provider    | none     | provider's           | Works; sends reply text to the provider                |
| Breeze TTS 2 (BETA)                | Vulkan / CPU       | ~2.6 GB  | English, Mandarin    | No Linux build yet                                     |

Without a GPU to spare, for example on battery, use **Kokoro** for a natural
voice or **eSpeak NG** when you want no download at all. eSpeak sounds robotic,
but it starts instantly and draws almost no power.

## Kokoro voice

[Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) is a small neural
text-to-speech model (Apache-2.0). Capri speaks with its `af_heart` voice, a
warm American English female voice. It runs on the CPU only, with no GPU and no
Python: [ONNX Runtime](https://onnxruntime.ai/) runs the model inside the
desktop app.

1. Install eSpeak NG (see below). Kokoro uses it to turn text into phonemes.
2. In **Voice models**, choose **Kokoro 82M · Heart** and press **Download voice
   model**. It downloads about 205 MB: the fp16 model and the voice styles from
   the [kokoro-onnx release](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0),
   each checked against the size and SHA-256 pinned in
   `config/voice/kokoro-tts-upstream.json`. Files go to `data/speech/kokoro/`.
3. Press **Use this voice model**.

Speed depends on your CPU. On a 4-core Ryzen 5 3550H it makes speech about twice
as fast as it plays, so Capri starts talking two or three seconds after the first
sentence is written and then keeps up. The first line after Capri starts also
loads the model, about two seconds more. Inference uses one thread per physical
core and runs in a worker thread, so the app stays responsive while Kokoro is
busy.

The model stays in memory while Kokoro is the selected voice: about 300 MB, rising to about 400 MB while it speaks.
Choosing another voice, **Quit and unload models**, or quitting Capri frees it.

How text becomes speech, in `apps/desktop/main/voice/kokoro-phonemes.mjs` and
`kokoro-voice.mjs`: eSpeak NG turns the text into IPA phonemes the way the
Python `kokoro-onnx` package does, punctuation included. Those phonemes map to
token ids, and the model renders them with the voice's style for that length.
Lines longer than 510 tokens are split at sentences, then clauses, then words,
and joined with a short pause. The Node output is identical to `kokoro-onnx` for
the same text, except for one stress mark on a lone function word such as "what"
after punctuation: espeak's command-line tool stresses it, its library does not.

## eSpeak NG system voice

eSpeak NG is a formant synthesizer: it builds speech from rules instead of a
neural model, so there are no weights to download and nothing touches the GPU.

1. Install it: `sudo pacman -S espeak-ng` (Debian/Ubuntu: `sudo apt install espeak-ng`,
   Fedora: `sudo dnf install espeak-ng`).
2. In **Voice models**, choose **System voice · eSpeak NG** for each language you
   want it to speak and press **Use this voice model**. It shows as installed as
   soon as `espeak-ng` is on your `PATH`; there is no download button.
3. Turn voice on with the speaker button in the top bar.

If eSpeak NG has no voice for a language, selecting it fails with a message and
the previous choice stays. Capri's speech languages map to eSpeak voices as
follows: English uses `en-us` (falling back to `en-gb`), Mandarin `cmn`,
Norwegian `nb`, Brazilian Portuguese `pt-br`, French `fr-fr`; the others use
eSpeak's voice of the same code.

Capri speaks with eSpeak's female `f5` variant. The adapter lives in
`apps/desktop/main/voice/espeak-voice.mjs`. Each line is sent to `espeak-ng` through
standard input, so spoken text never appears in the process list. Its 22.05 kHz
output is resampled to the 24 kHz PCM the player expects. Lines are limited to
1,200 characters and 45 seconds of audio, the same limits as the other voices.
No audio is written to disk.

## Playback and controls

- The speaker button in the top bar turns speech on and off; the choice is saved.
- The stop button or **Esc** stops playback and drops the speech queue. A new
  message also interrupts the previous reply. While Capri is still speaking
  after the text has finished, you can both send a new message and stop speech.
- Saved history is not read aloud again at startup.
- Code is never read aloud. Asterisks and emoji are removed from new replies
  before they are shown or spoken; words inside stray asterisks are kept.
- In the neutral standing pose the mouth follows the loudness (RMS) of the audio
  actually playing and closes in pauses. This is amplitude animation, not
  phoneme recognition. Other poses keep their chosen expression.

### Sentence-by-sentence synthesis

Speech is generated **one whole sentence at a time**, not streamed as audio
tokens. Capri starts speaking while the language model is still writing, but
each sentence is synthesized in full before it plays. Sentences end at `.`, `?`,
`!`, `;` and `…`; commas and colons do not split them. Decimal numbers,
abbreviations and closing quotes are handled. The last unfinished fragment is
sent only once the text is complete. A sentence too long for the voice is not cut
in the middle or silently truncated: Capri reports the limit, and the full text
stays on screen.

### Subtitles

Subtitles follow playback. The length of every PCM chunk is known from its
sample count, so the page turns when the matching sentence starts to sound.
Within one long sentence the timing of each part is estimated from its length;
there is no per-word alignment. Manual pause and scrolling through history
suspend following; resuming jumps back to the current line. With speech off,
subtitles fall back to a reading timer.

## Local Chatterbox service

The Chatterbox voices run in a local Python service from
`integrations/voice_runtime/`, using `.runtime/voice-training-venv/`. Capri
starts it on demand. eSpeak NG, Breeze and the Voice API do not use it.

- It listens on `127.0.0.1:8101`. Its token is kept in
  `data/speech/companion-voice-token`. Every request, including health checks,
  needs the token, and requests carrying an `Origin` header are refused. Neither
  the token nor local paths reach the renderer.
- The pinned base model and the hashes of the adapter and reference are checked
  at startup.
- It handles one request at a time; a concurrent request gets `409`. Stop
  cancels the specific request, checked between tokens and acoustic-model steps.
- Synthesis uses FP32 with no quantization, timbre change or compression. Audio
  travels as mono Float32 PCM at 24 kHz over IPC to Web Audio.

`config/companion-voice.json` controls it:

| Key             | Meaning                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `profileDir`    | Exported voice profile to speak with                                                                                            |
| `decoderDevice` | `auto`, `cpu` or `cuda:0`. `auto` moves the decoder to the GPU only when enough VRAM is free, and keeps it on the CPU otherwise |
| `mergeAdapter`  | Merge the LoRA adapter into the weights once, in memory. Exported files on disk are not changed                                 |
| `cudaGraph`     | Capture the generation loop as a CUDA Graph. It is checked against a normal forward pass at startup, with FP32 as fallback      |

The service reports ready only after warming up. To free its memory before a
game or other heavy work, use **Quit and unload models** or `npm stop`. Hiding
Capri to the tray leaves the service running.

### Your own trained profile

1. Install the voice environment with `node tools/setup/setup.mjs voice` and
   check it with
   `.runtime/voice-training-venv/bin/python -m integrations.voice_training doctor`.
   Put the source recordings in `data/voices/capri/en/raw/`: WAV or FLAC,
   ideally 44.1 or 48 kHz, with no speed, pitch or formant changes. Use one
   speaker, complete lines of 2–12 s (0.8–18 s is the hard limit), no music,
   effects or other voices, and keep a separate neutral reference of 8–12 s.
   Everything together must fit in 300 s. Recordings, transcripts and runs stay
   in `data/`, which Git ignores; the model licence gives no right to
   redistribute a character's voice.
2. After training and listening, export the checkpoint you chose:

   ```sh
   .runtime/voice-training-venv/bin/python -m integrations.voice_training \
     export --adapter RUN_ID/epoch-006 --name capri-en-v1
   ```

   For a dataset with its own configuration, pass `--config <file>` before
   `export`.

3. Point `profileDir` in `config/companion-voice.json` at the export.

## Voice in calls

Routing Capri's voice into a call app (a virtual microphone) is not available on
Linux yet. The planned mechanism is a PipeWire null sink and its monitor source;
see the [roadmap](../ROADMAP.md#later-features-not-ported-yet).

## Verification

- `tests/desktop/voice/kokoro-voice.test.mjs`: phonemes against `kokoro-onnx`'s output for 20
  tricky lines (numbers, quotes, brackets, abbreviations), batch splitting,
  reading voice styles from numpy archives, the worker protocol, cancellation and
  the installer.
- `tests/desktop/voice/espeak-voice.test.mjs`: voice mapping, decoding eSpeak's piped WAV,
  stdin-only text, cancellation, and a real synthesis run when `espeak-ng` is
  installed.
- `tests/desktop/voice/desktop-voice.test.mjs`: streaming text handling, words kept inside
  stray emphasis, code not read aloud, stale replies cancelled, PCM playback order.
- `tests/desktop/voice/desktop-subtitles.test.mjs` and `node tools/verify/verify-speech-subtitles.mjs`:
  subtitles against Electron's real audio clock, using synthetic PCM.
- `node tools/verify/verify-companion-voice.mjs`: a short real request through
  the selected local voice, played back in Electron, with stop and mute. It
  reports to `logs/companion-voice-integration.json` and does not judge how
  natural the voice sounds.
- `npm run benchmark:latency`: three real replies from the model to the voice,
  with service start-up timed separately.
