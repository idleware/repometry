import type { Plugin } from '../../engine/plugin.js';
import type { PluginManifest } from '../../engine/plugin-manifest.js';
import type { JsonValue } from '../../model/plugin-data.js';
import type { ParserPlugin } from './parser-order.js';

export interface PluginReference {
  readonly use: string;
  readonly options?: JsonValue;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
}

const registration = Symbol('repometry.configured-plugin');

type Registration = Omit<PluginReference, 'options'> & {
  readonly builtIn: boolean;
  readonly versionSource: string;
  readonly image?: string;
  readonly requires?: PluginManifest['requires'];
};

export type RegisteredPlugin = ParserPlugin & { readonly [registration]: Registration };

export function registeredPlugin(plugin: ParserPlugin, metadata: Registration): RegisteredPlugin {
  return { ...plugin, [registration]: metadata };
}

export function pluginRegistration(plugin: Plugin): Registration | undefined {
  return (plugin as Partial<RegisteredPlugin>)[registration];
}
