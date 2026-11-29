import { start } from '../content/app';
import { createUserscriptPlatform } from './platform';

if (window.top === window.self) start(createUserscriptPlatform());
