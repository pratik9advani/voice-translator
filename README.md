# Voice Translator

Speak on one phone and hear it in another language, both ways. After a one-time download it works offline.
English, Hindi, French, Spanish and German.

- **Speech to text:** [TinyASR](https://github.com/dkaraush/tinyasr) (Apache 2.0, see `vendor/tinyasr-LICENSE.txt`), which includes Silero VAD (MIT).
- **Translation:** [Bergamot translator](https://github.com/browsermt/bergamot-translator) (MPL 2.0) with [Mozilla's translation models](https://github.com/mozilla/translations). Pairs without English go through English.
- **Spoken result:** the phone's own text-to-speech voices.

It is a static site with no build step. Serve this folder over HTTPS, which the microphone and offline mode require.
To run it on a computer: `python3 -m http.server 8000`, then open http://localhost:8000.
To add a language, see the note at the top of `app.js`. After changing any app file, raise the `shell-1` number in `sw.js`.
