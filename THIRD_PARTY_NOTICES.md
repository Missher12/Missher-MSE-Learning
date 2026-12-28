# Third party notices

## Google Research RRSI selection structure

`src/portable/rebuild/adaptive-selection.mjs` and the Rust ports in
`src/mse-core/src/{audit,research}.rs` adapt the small `judge` and `select_round` decision structure from
Google Research RRSI, commit `be50316e1db05914068a973f322770ef08ed7ba1`:
<https://github.com/google-research/rrsi/blob/be50316e1db05914068a973f322770ef08ed7ba1/rrsi/selection.py>

Copyright 2026 the rrsi Authors and Google LLC. Licensed under Apache License 2.0; the full license
text is included at `licenses/Apache-2.0.txt`. The module header identifies this adaptation and
summarizes the MSE-specific changes. MSE retains its own real-evidence thresholds, safety checks,
and persisted policy format.

## Rust recall entry page reader

The WebAssembly module builds with `serde`, `serde_core`, `serde_json`, and `itoa` under Apache
License 2.0, included at `licenses/Apache-2.0.txt`. Cargo records the dependency versions in
`src/recall-entry-page/Cargo.lock`.

`memchr` and `zmij` are distributed under the MIT license below.
`memchr` copyright (c) 2015 Andrew Gallant. `zmij` by David Tolnay.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
