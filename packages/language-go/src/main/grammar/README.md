# Rebuilding the Go grammar

The checked-in WASM uses upstream tree-sitter-go 0.25.0 with a patch for generic methods and expression arguments to `new`. Repometry records the patched grammar version in inspection profiles. The package integrity in `grammar.json` identifies the upstream npm archive.

Use tree-sitter CLI 0.25.10, Node.js 24 and Docker. Run the following from the repository root. The Docker image check pins the Emscripten build to the image used for the checked-in WASM.

```sh
set -eu
repository=$PWD
grammar_work=$(mktemp -d)
curl -fLsS https://registry.npmjs.org/tree-sitter-go/-/tree-sitter-go-0.25.0.tgz -o "$grammar_work/upstream.tgz"
test "$(openssl dgst -sha512 -binary "$grammar_work/upstream.tgz" | openssl base64 -A)" = \
  'APBc/Dq3xz/e35Xpkhb1blu5UgW+2E3RyGWawZSCNcbGwa7jhSQPS8KsUupuzBla8PCo8+lz9W/JDJjmfRa2tw=='
tar -xzf "$grammar_work/upstream.tgz" -C "$grammar_work"
patch -d "$grammar_work/package" -p1 < packages/language-go/src/main/grammar/tree-sitter-go.patch

docker pull --platform linux/amd64 emscripten/emsdk:4.0.4
test "$(docker image inspect -f '{{index .RepoDigests 0}}' emscripten/emsdk:4.0.4)" = \
  'emscripten/emsdk@sha256:47d573d5a86379a06f850de200d69407e6baa2d2f9c19d9e156a67db57f80f2f'

cd "$grammar_work/package"
tree-sitter generate --abi 15
DOCKER_DEFAULT_PLATFORM=linux/amd64 tree-sitter build --wasm --docker --output "$grammar_work/tree-sitter.wasm"
shasum -a 256 "$grammar_work/tree-sitter.wasm"
cmp "$grammar_work/tree-sitter.wasm" "$repository/packages/language-go/src/main/resources/tree-sitter.wasm"
```
