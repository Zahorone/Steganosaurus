# Steganosaurus

Steganosaurus encrypts a file with a password and hides it in a PNG or BMP image. The result is an ordinary-looking PNG;
with the same password the file can be extracted again. Everything runs in your browser – your password, files and
images are never sent anywhere.

- Web: https://steganosaurus.org
- Tor: http://2pucybrxk7sd6jtdbfuurcpys45x7ipxg3yoh375fkjuj6755i3rirqd.onion/

Slovensky: [README.sk.md](README.sk.md)

## The SG2 format in brief

The key is derived from the password with **Argon2id**. There are two modes:

- **Computer** – the strongest protection, the default on computers.
- **iPhone / iPad** – a lighter calculation that also works on phones, but makes guessing passwords cheaper for an attacker.

The encrypted file (AES-256-GCM) is hidden in the lowest bits of the image's pixels. SG2 changes fewer values than the
older SG1 and prefers places with detail, where a change is harder to notice. The order of the pixels depends on the
password. A lost password cannot be recovered. Images created in either mode are compatible with the Steganosaurus
apps for Mac, iPhone and iPad, which are not published yet.

Technical details:

| | Computer | iPhone / iPad |
|---|---|---|
| Argon2id (version 0x13, 32-byte output) | m = 2 097 152 KiB (2 GiB), t = 1, p = 4 | m = 262 144 KiB (256 MiB), t = 1, p = 4 |

Everything else is the same for both modes: 16-byte random salt; the Argon2id output is expanded with HKDF-SHA256 into
separate keys for encryption, pixel order and length; AES-256-GCM with the image dimensions as associated data;
embedding by ±1 changes with a syndrome-trellis code and HILL costs. The salt and the length go through the same code,
on pixels whose position is public. The mode and the format are not stored in the image, so extraction tries SG2 first
and then SG1, on computers and most iPads in both modes, on phones only in the iPhone / iPad mode.

Argon2id (`app/build/argon2.wasm`, built from `third_party/argon2`) and the SG2 embedding code (`app/build/sg2.wasm`,
built from `app/wasm/sg2core.c`) run as WebAssembly, all other cryptography uses the browser's Web Crypto API.

## Older images (SG1)

Releases up to `v2026.12.20` wrote the SG1 format. SG1 has a weakness: it stores the salt in places that depend only
on the image dimensions. Someone who knows this can tell, for many images and without the password, that the image
hides something, however small the file is. **The content stays encrypted**; only the hiding is weaker. SG2 fixes
this. Since this release the app writes only SG2 and still reads SG1. Releases up to `v2026.12.20` cannot read SG2
images.

If it matters that nobody notices the file, hide it again with this release **in a different photo** and stop sharing
the old image. Two versions of the same picture can be compared.

## Can it be detected?

Yes. We trained our own small neural network separately for each format and file size on 500 photos and tested it on
200 others, taken on different days. All the photos had been JPEGs and were reduced and cropped to 896 × 640. This is
how many images with a hidden file it caught when it was allowed to wrongly flag 5% of clean images:

| Hidden file | SG1 | SG2 |
|---|---|---|
| 1 KB (about 0.5% of capacity) | not measured* | 18% |
| 1% of capacity | not measured* | 20% |
| 2% of capacity | not measured* | 51% |
| 5% of capacity | 89% | 69% |
| 20% of capacity | 98% | 86% |

\* A check aimed at the known salt positions can catch SG1 at any file size.

We found no size at which the network was only guessing. The numbers are rough: most can be off by about 10 percentage
points. The test made it easier for the network, because it knew the source of the photos and the file size. On the
other hand, it was a small network with few photos, so a better one may catch more. Use a photo with detail, keep the
file as small as possible, at most about 1% of the capacity, and reduce the size of photos that were JPEGs first. Even
then there is no guarantee.

## Verify that the website runs this source

The app page at https://steganosaurus.org/app/ is a single self-contained HTML file (all scripts, texts and
both WebAssembly modules are inlined). Its SHA-256 must match the reproducible build from this repository:

```
curl -s https://steganosaurus.org/app/ | shasum -a 256      # Linux: sha256sum
```

Expected for release `v2026.12.28`: `50d0d9c7e4cd96db0a5378c4a985a10aad33dae2b26d8e645dbde9e2bf450d41` (see `SHA256SUMS.txt`).

Rebuild it yourself from a clean clone:

```
bash build.sh app                  # → app/dist/steganosaurus-web.html and its SHA-256
bash build.sh offline              # → app/dist/steganosaurus-offline.html (see Offline version)
shasum -a 256 -c SHA256SUMS.txt    # app page, offline file and both .wasm modules
```

`build.sh app` needs only `bash`, `node` and the standard macOS tools (`shasum`, `base64`, `awk`, `stat`). The build
scripts use BSD/macOS options (`stat -f`); building on Linux is not tested.

Optionally rebuild both WebAssembly modules, `argon2.wasm` from `third_party/argon2` and `sg2.wasm` from
`app/wasm/sg2core.c` (needs clang with the `wasm32-wasip1` and `wasm32-unknown-unknown` targets, `wasm-ld` and wasi-libc):

```
bash build.sh wasm                 # rewrites app/build/argon2.wasm and app/build/sg2.wasm
git diff --exit-code app/build/ && shasum -a 256 -c SHA256SUMS.txt
```

Both modules were rebuilt byte-identically on 2026-12-27 with: macOS 27.3.1 (Apple Silicon), Apple clang 21.0.0
(clang-2100.5.3.3), Homebrew LLD 23.1.7, Homebrew wasi-libc 34, Node.js v26.15.0. The app page and the offline file of
release `v2026.12.28` were rebuilt byte-identically from a clean clone on 2026-12-28 with Node.js v26.15.0.

## Offline version

The app is also available as a single HTML file, `steganosaurus-offline.html`, attached to the
[releases](https://github.com/Zahorone/Steganosaurus/releases) of this repository. Download it and open it in a browser
from your disk: no internet connection, no server and no installation are needed, and it can be passed on like any
other file. It is the same app as https://steganosaurus.org/app/, except that it never connects anywhere (its
Content-Security-Policy has no `connect-src`, so the download counter is not sent) and its footer links to the website
and this repository.

Anyone can pass on a modified copy, so check the file before using it. Its SHA-256 must be the same as in the release,
in `SHA256SUMS.txt` and on the contact page https://steganosaurus.org/en/contact/:

```
shasum -a 256 steganosaurus-offline.html     # Linux: sha256sum; Windows: certutil -hashfile steganosaurus-offline.html SHA256
```

Expected: `08645a4c5b46f96b55a345a2e110d718a04d74fffc6000a6ae819c4b29fba6fb`. The file is a build output and is not stored in git; rebuild it with
`bash build.sh offline` and compare.

The file is also signed with [minisign](https://jedisct1.github.io/minisign/), with two keys: the release has
`steganosaurus-offline.html.minisig2` (minisign 2, post-quantum SLH-DSA) and `steganosaurus-offline.html.minisig`
(Ed25519, for older minisign 0.x). The public keys `minisign2.pub` and `minisign.pub` are in this repository and on the
contact page. Put the file and its signature in one folder and run:

```
minisign -Vm steganosaurus-offline.html -p minisign2.pub     # minisign 2
minisign -Vm steganosaurus-offline.html -p minisign.pub      # minisign 0.x
```

A valid signature prints `Signature and comment signature verified` and the trusted comment
`steganosaurus-offline.html <release> sha256:<SHA-256>`.

Limitations:

- Computer mode needs a lot of memory (Argon2id with 2 GiB); on phones the web app offers only the iPhone / iPad mode.
- On iPhone the HTML file does not run when opened from the Files app; use https://steganosaurus.org there.

## Build and tests

```
bash build.sh app     # app page (app/dist/)
bash build.sh offline # offline file (app/dist/steganosaurus-offline.html)
bash build.sh site    # the website around the app (site/: home, privacy, contact, 404 in all languages)
bash build.sh test    # node --test in app/ and in the repository root
```

No packages and no `npm install` are needed, only Node.js and the standard macOS tools listed above. The repository
contains the tests that run without the private parts of the project. Not included, among others: tests of an
unpublished variant of the app, tests that need the test vectors and helper programs of the (unpublished) Mac/iPhone
core, and tests of the server and Docker deployment.
Four included tests are skipped: three need a private deployment target, one the unpublished variant of the app.

## Repository layout

```
app/              the app (one HTML page): src/ JavaScript modules and page template, i18n/ texts,
                  wasm/ C sources of the WebAssembly modules (SG2 code, Argon2 glue), build/ argon2.wasm and
                  sg2.wasm, scripts/ build, tests/
web/              the website around the app: templates, texts per language, icons, robots.txt, security.txt
scripts/          build of site/ (build_site.sh, build_site.mjs)
counter/          the counter service (Node.js, no packages)
deploy/           nginx and Docker Compose configuration, deployment scripts (own server with nginx and
                  Let's Encrypt; deploy/target.env.example), Tor onion service (deploy/onion/)
tests/            tests of the website and the counter
third_party/argon2/  Argon2 reference implementation, unchanged (LICENSE, SHA256SUMS)
build.sh          build and test commands for this repository
minisign2.pub, minisign.pub  public keys of the offline file signatures
```

Comments and internal notes in the scripts are in Slovak.

## Deployment

`deploy/` holds the production setup: the `steganosaurus-web` container (nginx with the security headers), the counter
container and the entry nginx `steganosaurus-edge` with Let's Encrypt (`compose.edge.yaml`, `edge/`). The target is
set in `deploy/target.env` (copy `deploy/target.env.example`); `deploy.sh` uploads a new release, `rollback.sh` switches
back, `check_live.sh` and `server_check.sh` only check. The one-time server preparation and the server runbook are not
part of this repository.

The Tor onion service is tor running on the host, not in Docker (`deploy/onion/steganosaurus.torrc`). Its
`HiddenServicePort` points to a separate nginx server block on `127.0.0.1:8082` that ignores `X-Real-IP`, so all onion
visitors share one rate limit. The service key is backed up off the server.

## Privacy

The app sends no password, file or image. The site uses no cookies, stores nothing in the browser and loads nothing
from other servers. Only two totals are counted, both public on the home page:

- **A – visits:** counted from the web server's access log, which contains no IP address, no User-Agent and no exact time.
- **B – downloaded files:** after *Download file* in *Verify and extract*, the app sends an empty request carrying the
  single value `op=extract` (`POST /api/count`). Nothing else is sent or stored.

The entry server (reverse proxy) logs only failed and blocked requests, with IP address, time and requested address,
to block attacks automatically and fix malfunctions; these records are deleted after 8 days at the latest, and
automatic server backups may keep them for up to 10 more days. Details: https://steganosaurus.org/en/privacy/

## Support

Steganosaurus is free, with no ads and no tracking; if it helps you, you can support it on Buy Me a Coffee: https://buymeacoffee.com/peterdelac

## Security

Please report security issues privately – see [SECURITY.md](SECURITY.md).

## License

Steganosaurus is licensed under the GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later), see
[LICENSE](LICENSE). `third_party/argon2` is the Argon2 reference implementation, under CC0 1.0 or Apache License 2.0
at your option, see [third_party/argon2/LICENSE](third_party/argon2/LICENSE).
