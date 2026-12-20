# Third-party notices

Bayan includes or downloads the following third-party material.

## Bundled in this repository

| Component | Location | Licence |
|---|---|---|
| [transformers.js](https://github.com/huggingface/transformers.js) 3.8.1 | `bayan/vendor/transformers/transformers.min.js` | Apache-2.0, see [`bayan/vendor/transformers/LICENSE`](bayan/vendor/transformers/LICENSE) |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) | `bayan/vendor/transformers/ort-wasm-simd-threaded.jsep.*` | MIT, Copyright (c) Microsoft Corporation |
| [Amiri Quran](https://github.com/aliftype/amiri) font | `bayan/assets/amiri-quran-arabic.woff2` | SIL Open Font License 1.1, see [`bayan/assets/AMIRI-OFL.txt`](bayan/assets/AMIRI-OFL.txt) |
| Quran text, Tanzil Uthmani and Simple Clean editions | `bayan/data/quran-bundled.json` | [Tanzil terms of use](https://tanzil.net/docs/text_license): Creative Commons Attribution 3.0, verbatim copying only. Text from [tanzil.net](https://tanzil.net), retrieved via [alquran.cloud](https://alquran.cloud). |

## Downloaded at runtime (not in this repository)

| Component | Source | Licence |
|---|---|---|
| Whisper base fine-tuned on Quran recitation (default model) | [tarteel-ai/whisper-base-ar-quran](https://huggingface.co/tarteel-ai/whisper-base-ar-quran), ONNX export [yaltaieh/whisper-base-ar-quran-onnx](https://huggingface.co/yaltaieh/whisper-base-ar-quran-onnx) | Apache-2.0 |
| Prayer times | [AlAdhan API](https://aladhan.com/prayer-times-api) | Free public API |
| Quran text for surahs not bundled | [alquran.cloud](https://alquran.cloud) (Tanzil text) | As above |

## ONNX Runtime licence (MIT)

```
MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
