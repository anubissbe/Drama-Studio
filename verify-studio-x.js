#!/usr/bin/env node
// Studio X verification script
import fs from 'node:fs';
import path from 'node:path';

const root = 'C:\\Users\\bertc\\OneDrive\\Documenten\\Drama-Studio';
const checks = [];

function checkExists(p, desc) {
  const exists = fs.existsSync(path.join(root, p));
  checks.push({desc, ok: exists});
}

checkExists('src/config/projectInfo.js', 'projectInfo exists');
checkExists('public/workflows/nsfw', 'NSFW folder exists');
checkExists('public/workflows/nsfw/README.md', 'NSFW README exists');
checkExists('src/config/studioXComfyCloud.js', 'Studio X Comfy Cloud config exists');

console.log('Studio X Verification Report');
console.log('============================');
checks.forEach(c => console.log(`${c.ok ? '✓' : '✗'} ${c.desc}`));
