import { readFileSync } from 'node:fs';

const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
const tauriVersion = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).version;
const cargoToml = readFileSync('src-tauri/Cargo.toml', 'utf8');
const packageStart = cargoToml.indexOf('[package]');
const afterPackage = packageStart >= 0 ? cargoToml.slice(packageStart + '[package]'.length) : '';
const nextSection = afterPackage.search(/\n\[/);
const packageSection = nextSection >= 0 ? afterPackage.slice(0, nextSection) : afterPackage;
const cargoVersion = packageSection.match(/^version\s*=\s*"([^"]+)"/m)?.[1];

if (!cargoVersion) throw new Error('Could not read the package version from src-tauri/Cargo.toml');
const versions = { packageVersion, tauriVersion, cargoVersion };
if (new Set(Object.values(versions)).size !== 1) {
  throw new Error(`Release versions do not match: ${JSON.stringify(versions)}`);
}

const releaseTag = process.env.RELEASE_TAG?.trim();
if (releaseTag && releaseTag !== `v${packageVersion}`) {
  throw new Error(`Tag ${releaseTag} does not match app version v${packageVersion}`);
}

console.log(`Release version verified: ${packageVersion}${releaseTag ? ` (${releaseTag})` : ''}`);
