import { findPackageJSON } from 'node:module';
import { bundleLanguage } from '@repometry/cli/internal/distribution';
import type { Distribution } from '@repometry/cli/internal/distribution';
import { babelProvider, jsSecurity } from '@repometry/language-javascript/internal/bundled.js';
import goManifest from '@repometry/language-go';
import pythonManifest from '@repometry/language-python';
import javaManifest from '@repometry/language-java';
import phpManifest from '@repometry/language-php';
import rubyManifest from '@repometry/language-ruby';
import kotlinManifest from '@repometry/language-kotlin';
import hclManifest from '@repometry/language-hcl';
import luaManifest from '@repometry/language-lua';
import scalaManifest from '@repometry/language-scala';
import elixirManifest from '@repometry/language-elixir';
import rustManifest from '@repometry/language-rust';
import rManifest from '@repometry/language-r';
import zigManifest from '@repometry/language-zig';
import ocamlManifest from '@repometry/language-ocaml';
import perlManifest from '@repometry/language-perl';
import csharpManifest from '@repometry/language-csharp';
import cManifest from '@repometry/language-c';
import cppManifest from '@repometry/language-cpp';
import swiftManifest from '@repometry/language-swift';
import bashManifest from '@repometry/language-bash';
import dartManifest from '@repometry/language-dart';
import objcManifest from '@repometry/language-objc';
import powershellManifest from '@repometry/language-powershell';
import haskellManifest from '@repometry/language-haskell';
import erlangManifest from '@repometry/language-erlang';

import groovyManifest from '@repometry/language-groovy';
import fsharpManifest from '@repometry/language-fsharp';
import juliaManifest from '@repometry/language-julia';
import clojureManifest from '@repometry/language-clojure';
import fortranManifest from '@repometry/language-fortran';
import pascalManifest from '@repometry/language-pascal';
import solidityManifest from '@repometry/language-solidity';

const distribution: Distribution = {
  bundled: [
    babelProvider,
    jsSecurity,
    bundleLanguage(goManifest),
    bundleLanguage(pythonManifest),
    bundleLanguage(javaManifest, true),
    bundleLanguage(phpManifest, true),
    bundleLanguage(rubyManifest, true),
    bundleLanguage(kotlinManifest, true),
    bundleLanguage(hclManifest, true),
    bundleLanguage(luaManifest, true),
    bundleLanguage(scalaManifest, true),
    bundleLanguage(elixirManifest, true),
    bundleLanguage(rustManifest, true),
    bundleLanguage(rManifest, true),
    bundleLanguage(zigManifest, true),
    bundleLanguage(ocamlManifest, true),
    bundleLanguage(perlManifest, true),
    bundleLanguage(csharpManifest, true),
    bundleLanguage(cManifest, true),
    bundleLanguage(cppManifest, true),
    bundleLanguage(swiftManifest, true),
    bundleLanguage(bashManifest, true),
    bundleLanguage(dartManifest, true),
    bundleLanguage(objcManifest, true),
    bundleLanguage(powershellManifest, true),
    bundleLanguage(haskellManifest, true),
    bundleLanguage(erlangManifest, true),
    bundleLanguage(groovyManifest, true),
    bundleLanguage(fsharpManifest, true),
    bundleLanguage(juliaManifest, true),
    bundleLanguage(clojureManifest, true),
    bundleLanguage(fortranManifest, true),
    bundleLanguage(pascalManifest, true),
    bundleLanguage(solidityManifest, true),
  ],
  moduleUrl: import.meta.url,
  packageUrl: new URL('../../../package.json', import.meta.url).href,
  resolvePackage: name => ({ url: import.meta.resolve(name), manifest: findPackageJSON(name, import.meta.url) }),
};

export default distribution;
