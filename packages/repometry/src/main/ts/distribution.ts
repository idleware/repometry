import { findPackageJSON } from 'node:module';
import { bundleLanguage } from '@repometry/cli/internal/distribution';
import type { Distribution } from '@repometry/cli/internal/distribution';
import { babelProvider, jsSecurity } from '@repometry/language-javascript/internal/bundled.js';
import goManifest from '@repometry/language-go';
import pythonManifest from '@repometry/language-python';
import javaManifest from '@repometry/language-java';
import phpManifest from '@repometry/language-php';

const distribution: Distribution = {
  bundled: [
    babelProvider,
    jsSecurity,
    bundleLanguage(goManifest),
    bundleLanguage(pythonManifest),
    bundleLanguage(javaManifest, true),
    bundleLanguage(phpManifest, true),
  ],
  moduleUrl: import.meta.url,
  packageUrl: new URL('../../../package.json', import.meta.url).href,
  resolvePackage: name => ({ url: import.meta.resolve(name), manifest: findPackageJSON(name, import.meta.url) }),
};

export default distribution;
