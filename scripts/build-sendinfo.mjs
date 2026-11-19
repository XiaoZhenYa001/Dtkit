import { spawnSync } from 'node:child_process';
const result = spawnSync('cargo', ['build', '--release', '--locked', '--manifest-path', 'components/sendinfo-receiver/Cargo.toml'], { stdio: 'inherit', shell: false });
if (result.error) { console.error(result.error.message); process.exit(1); }
process.exit(result.status ?? 1);
