import { start } from './app';
import { createExtensionPlatform } from './platform/extension';

void start(createExtensionPlatform()).catch((e) => console.error('[MangaLens] failed to start', e));
