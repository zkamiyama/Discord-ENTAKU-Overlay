# Third-party notices

This application bundles JavaScript, WebAssembly decoders, and the Bun runtime. The Windows binary ZIP includes license notices but not the application source tree. The matching application source and build scripts are available from the Source code archives of the same GitHub release; the exact commit is recorded in BUILD-INFO.json. User-supplied avatars and studio models are not included in the repository or distribution; their licenses remain the user's responsibility.

| Component | Use | Notice |
|---|---|---|
| Phosphor Icons 2.1.1 | Selected SVG icons, no font files | MIT; `licenses/Phosphor-LICENSE.txt` in the distribution |
| Spark 2.4.0 | Static Gaussian splats, LoD generation, embedded worker JavaScript and WebAssembly | MIT; Copyright World Labs, Inc.; `licenses/Spark-LICENSE.txt` in the distribution; source commit `ffe210dc0a45d0515a06c9235878108112827d61` |
| Three.js 0.187.0 | Rendering, GLTFLoader, LoadingManager, controls and math | MIT; `licenses/three-LICENSE.txt` in the distribution |
| Draco | Unmodified glTF decoder shipped with Three.js | Apache-2.0; `licenses/Apache-2.0.txt`, `licenses/Draco-README.md`; Copyright the Draco Authors |
| Basis Universal | Unmodified KTX2 transcoder shipped with Three.js | Apache-2.0; `licenses/Apache-2.0.txt`, `licenses/Basis-README.md`; Copyright 2019-2026 Binomial LLC |
| meshoptimizer | Official decoder included in Three.js addons | MIT; Copyright 2016-2026 Arseny Kapoulkine; `licenses/meshoptimizer-LICENSE.md` |
| fflate 0.8.3 | Bounded ZIP import and release packaging | MIT; Copyright 2023 Arjun Barrett; `licenses/fflate-LICENSE.txt` |
| busboy 1.6.0 and streamsearch 1.1.0 | Stream multipart environment uploads to disk | MIT. See `licenses/busboy-LICENSE.txt` and `licenses/streamsearch-LICENSE.txt` |
| ImageScript 4.2.1 | Decode PNG and static WebP pixels for avatar silhouette bounds | MIT; `licenses/ImageScript/LICENSE`, upstream `THIRD_PARTY_NOTICES.md` and its referenced license files are preserved under `licenses/ImageScript/` |
| mfm-js 0.28.0 | Parse Misskey text into a static, bounded text representation | MIT; Copyright 2020-2022 Marihachi and other contributors; `licenses/mfm-js-LICENSE.txt` |
| @misskey-dev/emoji-data 17.0.3 | Emoji matching used by mfm-js | Upstream package declares MIT AND CC-BY-4.0 AND Unicode-3.0; the package notice and every shipped LICENSE-* are preserved as `licenses/emoji-data-*`; no emoji image assets are fetched or bundled by ENTAKU |
| Bun 1.4.4 and bundled components | Compiled application runtime | `licenses/Bun-LICENSE.md` preserves upstream's license and component/source list |

Draco source: https://github.com/google/draco

Basis Universal source: https://github.com/BinomialLLC/basis_universal

Meshoptimizer source: https://github.com/zeux/meshoptimizer

MFM parser source: https://github.com/misskey-dev/mfm.js

Misskey emoji definitions and upstream attribution: https://github.com/misskey-dev/emojis

Bun source and bundled-library notices: https://github.com/oven-sh/bun/tree/bun-v1.4.4

The application source is provided under this repository's LICENSE. Upstream runtime and bundled components retain their own terms. JavaScriptCore/WebKit source and license references are listed in Bun's notices. A compiled executable does not replace those notices or upstream source obligations.

TypeScript, Playwright, and type packages are development tools and are not included as application runtime dependencies. See the corresponding source archive's README.md for build instructions. No font files are distributed.

Discord and OBS are separate applications and are not included. StreamKit compatibility authentication is an explicitly enabled interoperability path, not an independently approved application credential. It does not itself establish permission to distribute that authentication method. User tokens are not extracted and self-bots are not used.

Spark source and bundled implementation: https://github.com/sparkjsdev/spark/tree/ffe210dc0a45d0515a06c9235878108112827d61

The eight generated Gaussian fixture characters and their proxy meshes are original synthetic test data dedicated under CC0-1.0. They are not scanned people or third-party character models. The application code and generator remain under MIT.
