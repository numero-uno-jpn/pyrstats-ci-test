# Test code only: not a release

**This repository holds test code only.** It is a temporary copy of a C++ port of
[rStats.js](https://github.com/numero-uno-jpn/rStats.js) (1.49.3) with its Python bindings, put here only to try builds
and tests on Linux, macOS and Windows with GitHub Actions. Do not use it or depend on it: it is incomplete, unsupported, and may be changed
or deleted at any time.

`port/generated` is converted by a program from the TypeScript of rStats.js. The workflow is
`.github/workflows/linux-test.yml`.

License: MIT (`LICENSE`). Libraries of others, each under its own license: `third_party/mimalloc`,
`third_party/nlohmann` (MIT, in the header of the file), `third_party/quickjs`, `third_party/simdutf`. The notices of
rStats.js itself are in its
[THIRD_PARTY_NOTICES.md](https://github.com/numero-uno-jpn/rStats.js/blob/v1.49.3/THIRD_PARTY_NOTICES.md).
