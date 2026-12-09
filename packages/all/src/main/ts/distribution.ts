import { findPackageJSON } from 'node:module';
import { bundleLanguage } from '@repometry/cli/internal/distribution';
import type { Distribution } from '@repometry/cli/internal/distribution';
import { babelProvider, jsSecurity } from '@repometry/language-javascript';
import goManifest, { go } from '@repometry/language-go';
import pythonManifest, { python } from '@repometry/language-python';
import javaManifest, { java } from '@repometry/language-java';
import phpManifest, { php } from '@repometry/language-php';
import rubyManifest, { ruby } from '@repometry/language-ruby';
import kotlinManifest, { kotlin } from '@repometry/language-kotlin';
import hclManifest, { hcl } from '@repometry/language-hcl';
import luaManifest, { lua } from '@repometry/language-lua';
import scalaManifest, { scala } from '@repometry/language-scala';
import elixirManifest, { elixir } from '@repometry/language-elixir';
import rustManifest, { rust } from '@repometry/language-rust';
import rManifest, { r } from '@repometry/language-r';
import zigManifest, { zig } from '@repometry/language-zig';
import ocamlManifest, { ocamlLanguage } from '@repometry/language-ocaml';
import perlManifest, { perl } from '@repometry/language-perl';
import csharpManifest, { csharp } from '@repometry/language-csharp';
import cManifest, { c } from '@repometry/language-c';
import cppManifest, { cpp } from '@repometry/language-cpp';
import swiftManifest, { swift } from '@repometry/language-swift';
import bashManifest, { bash } from '@repometry/language-bash';
import dartManifest, { dart } from '@repometry/language-dart';
import objcManifest, { objc } from '@repometry/language-objc';
import powershellManifest, { powershell } from '@repometry/language-powershell';
import haskellManifest, { haskell } from '@repometry/language-haskell';
import erlangManifest, { erlang } from '@repometry/language-erlang';

import groovyManifest, { groovy } from '@repometry/language-groovy';
import fsharpManifest, { fsharp } from '@repometry/language-fsharp';
import juliaManifest, { julia } from '@repometry/language-julia';
import clojureManifest, { clojure } from '@repometry/language-clojure';
import fortranManifest, { fortran } from '@repometry/language-fortran';
import pascalManifest, { pascalType } from '@repometry/language-pascal';
import solidityManifest, { solidity } from '@repometry/language-solidity';

const distribution: Distribution = {
  bundled: [
    babelProvider,
    jsSecurity,
    bundleLanguage(goManifest, go.language),
    bundleLanguage(pythonManifest, python.language),
    bundleLanguage(javaManifest, java.language, true),
    bundleLanguage(phpManifest, php.language, true),
    bundleLanguage(rubyManifest, ruby.language, true),
    bundleLanguage(kotlinManifest, kotlin.language, true),
    bundleLanguage(hclManifest, hcl.language, true),
    bundleLanguage(luaManifest, lua.language, true),
    bundleLanguage(scalaManifest, scala.language, true),
    bundleLanguage(elixirManifest, elixir.language, true),
    bundleLanguage(rustManifest, rust.language, true),
    bundleLanguage(rManifest, r.language, true),
    bundleLanguage(zigManifest, zig.language, true),
    bundleLanguage(ocamlManifest, ocamlLanguage, true),
    bundleLanguage(perlManifest, perl.language, true),
    bundleLanguage(csharpManifest, csharp.language, true),
    bundleLanguage(cManifest, c.language, true),
    bundleLanguage(cppManifest, cpp.language, true),
    bundleLanguage(swiftManifest, swift.language, true),
    bundleLanguage(bashManifest, bash.language, true),
    bundleLanguage(dartManifest, dart.language, true),
    bundleLanguage(objcManifest, objc.language, true),
    bundleLanguage(powershellManifest, powershell.language, true),
    bundleLanguage(haskellManifest, haskell.language, true),
    bundleLanguage(erlangManifest, erlang.language, true),
    bundleLanguage(groovyManifest, groovy.language, true),
    bundleLanguage(fsharpManifest, fsharp.language, true),
    bundleLanguage(juliaManifest, julia.language, true),
    bundleLanguage(clojureManifest, clojure.language, true),
    bundleLanguage(fortranManifest, fortran.language, true),
    bundleLanguage(pascalManifest, pascalType, true),
    bundleLanguage(solidityManifest, solidity.language, true),
  ],
  moduleUrl: import.meta.url,
  packageUrl: new URL('../../../package.json', import.meta.url).href,
  resolvePackage: name => ({ url: import.meta.resolve(name), manifest: findPackageJSON(name, import.meta.url) }),
};

export default distribution;
