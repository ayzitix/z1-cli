# Embedded Obscura for Z1

The engine source comes from [Obscura at e0a0264](https://github.com/h4ckf0r0day/obscura/tree/e0a0264117dbd909874d378bd0892ea9a3e6b110).
Obscura is distributed under the [Apache License 2.0](LICENSE). Its bundled
dependencies and assets keep their original license files.

The Z1 changes are the workspace member list and lockfile and the `bridge/`
crate. The bridge links `obscura-browser` with default features. It accepts
one JSON command per line on standard input and returns one JSON response
per line on standard output. Standard input closing ends the browser session.
The original Obscura CLI and its MCP and CDP servers are outside this build.
The stock build also omits the optional renderer's bundled font binaries.
Restore those assets from the pinned upstream revision to build the renderer.

## Build

Install a Rust toolchain that supports the checked-in lockfile and the native
linker for your target. On Windows, use an x64 Visual Studio Developer
PowerShell with the C++ Build Tools and Windows SDK, and put Cargo on PATH.
Run this command in the Z1 CLI checkout.

```sh
npm run build:obscura
```

The first build downloads locked Cargo dependencies and the V8 archive used by
the Rust V8 package. Z1 launches the resulting `target/release/z1-obscura`
binary, with the `.exe` suffix on Windows, from this directory. A distribution
can ship the prebuilt binary at that location so users do not need Rust.
