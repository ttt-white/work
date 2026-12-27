import { recordTree } from './artifacts.mjs';

const target = process.argv[2];
if (target === 'mobile') recordTree('build', target, 'build/mobile/site');
else if (target === 'web') recordTree('build', target, 'dist');
else throw Error('Expected web or mobile');
