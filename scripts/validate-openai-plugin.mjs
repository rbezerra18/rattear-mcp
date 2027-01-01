import fs from 'node:fs';
import path from 'node:path';

const PLUGIN_DIR = path.resolve(process.cwd(), 'openai-plugin');
const SUPPORTED_CATEGORIES = new Set([
  'Productivity',
  'Creativity',
  'Developer Tools',
  'Business & Operations',
  'Data & Analytics',
  'Communication',
  'Education & Research',
  'Security',
  'Finance',
  'Healthcare',
  'Travel',
  'Entertainment',
  'Other',
]);

const PROMO_RE = /\b(100%\s+free|free\s+trial|promo(?:tion)?|gratis|gratuit[oa])\b|\bfree,\s+read-only|\bfree\s+no-signup|\bfree\s+read-only/i;

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`VALIDATION FAILED: ${msg}`);
  }
}

function relativeLuminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function readUtf8NoBom(filePath) {
  const buf = fs.readFileSync(filePath);
  assert(!(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf), `${filePath} contains a UTF-8 BOM`);
  return buf.toString('utf8');
}

const pluginJsonPath = path.join(PLUGIN_DIR, 'plugin.json');
const mcpJsonPath = path.join(PLUGIN_DIR, 'mcp.json');
const plugin = JSON.parse(readUtf8NoBom(pluginJsonPath));
const mcp = JSON.parse(readUtf8NoBom(mcpJsonPath));

assert(plugin.$schema === 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', 'Invalid plugin $schema');
assert(/^[a-z0-9-]+$/.test(plugin.name) && plugin.name.length <= 64, 'Invalid plugin name');
assert(/^\d+\.\d+\.\d+$/.test(plugin.version), 'Invalid SemVer version');
assert(typeof plugin.description === 'string' && plugin.description.length > 0, 'Missing description');
assert(!PROMO_RE.test(plugin.description), 'Guideline 1.3: promotional/pricing claim in root description');

const ext = plugin.extensions?.['com.openai'];
assert(ext && typeof ext === 'object', 'Missing extensions["com.openai"]');

const iface = ext.interface;
assert(iface && typeof iface === 'object', 'Missing extensions["com.openai"].interface');
assert(typeof iface.displayName === 'string' && iface.displayName.length > 0 && iface.displayName.length <= 30 && !iface.displayName.endsWith('MCP'), 'Invalid displayName');
assert(typeof iface.shortDescription === 'string' && !iface.shortDescription.includes('\n') && iface.shortDescription.length <= 30, `shortDescription too long (${iface.shortDescription?.length})`);
assert(typeof iface.longDescription === 'string' && iface.longDescription.length <= 4000, 'longDescription too long');
assert(!PROMO_RE.test(iface.shortDescription) && !PROMO_RE.test(iface.longDescription), 'Guideline 1.3: promotional/pricing claim in interface descriptions');
assert(SUPPORTED_CATEGORIES.has(iface.category), `Unsupported category: ${iface.category}`);
assert(Array.isArray(iface.capabilities) && iface.capabilities.length >= 1 && iface.capabilities.length <= 20, 'Invalid capabilities');
for (const cap of iface.capabilities) {
  assert(typeof cap === 'string' && cap.length > 0 && cap.length <= 120 && !cap.includes('\n'), `Invalid capability: ${cap}`);
}
for (const key of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL']) {
  assert(typeof iface[key] === 'string' && iface[key].startsWith('https://'), `Invalid ${key}: ${iface[key]}`);
}
assert(Array.isArray(iface.defaultPrompt) && iface.defaultPrompt.length >= 1 && iface.defaultPrompt.length <= 3, 'defaultPrompt must have 1-3 items');
const seenPrompts = new Set();
for (const prompt of iface.defaultPrompt) {
  assert(typeof prompt === 'string' && prompt.trim().length > 0 && prompt.length <= 120, `Invalid defaultPrompt: ${prompt}`);
  assert(!prompt.includes('@'), `defaultPrompt should not include @mentions: ${prompt}`);
  assert(!seenPrompts.has(prompt.toLowerCase()), `Duplicate defaultPrompt: ${prompt}`);
  seenPrompts.add(prompt.toLowerCase());
}

// Brand color format and WCAG AA contrast checks
assert(/^#[0-9A-Fa-f]{6}$/.test(iface.brandColor), `Invalid brandColor: ${iface.brandColor}`);
assert(/^#[0-9A-Fa-f]{6}$/.test(iface.brandColorDark), `Invalid brandColorDark: ${iface.brandColorDark}`);
const lightContrast = contrastRatio(iface.brandColor, '#FFFFFF');
const darkContrast = contrastRatio(iface.brandColorDark, '#212121');
assert(lightContrast >= 4.5, `brandColor contrast vs #FFFFFF too low: ${lightContrast.toFixed(2)}`);
assert(darkContrast >= 4.5, `brandColorDark contrast vs #212121 too low: ${darkContrast.toFixed(2)}`);

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
for (const imgKey of ['composerIcon', 'logo']) {
  const rel = iface[imgKey];
  assert(typeof rel === 'string' && rel.startsWith('./'), `${imgKey} must start with ./`);
  const full = path.join(PLUGIN_DIR, rel.slice(2));
  assert(fs.existsSync(full), `${imgKey} file missing: ${full}`);
  const buf = fs.readFileSync(full);
  assert(buf.length <= 5 * 1024 * 1024, `${imgKey} exceeds 5 MiB`);
  assert(buf.subarray(0, 8).equals(PNG_SIG), `${imgKey} is not a valid PNG`);
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  assert(w === h && w >= 48 && w <= 4096, `${imgKey} must be square 48..4096px, got ${w}x${h}`);
}

const review = ext.review;
assert(review && review.test_cases, 'Missing review.test_cases');
assert(review.test_credentials === undefined && review.reviewer_instructions === undefined, 'Never put test_credentials or reviewer_instructions in ZIP');
assert(Array.isArray(review.test_cases.positive) && review.test_cases.positive.length === 5, 'Must have exactly 5 positive test cases');
assert(Array.isArray(review.test_cases.negative) && review.test_cases.negative.length === 3, 'Must have exactly 3 negative test cases');
for (const tc of review.test_cases.positive) {
  assert(tc.description && tc.prompt && tc.tools_triggered && tc.expected_behavior, `Incomplete positive test case: ${tc.description}`);
}
for (const tc of review.test_cases.negative) {
  assert(tc.description && tc.prompt && tc.expected_behavior, `Incomplete negative test case: ${tc.description}`);
  assert(!PROMO_RE.test(tc.expected_behavior), `Guideline 1.3: promotional wording in negative case: ${tc.description}`);
}
assert(review.commerce === false && typeof review.commerce_description === 'string', 'Missing commerce declaration');
assert(!PROMO_RE.test(review.commerce_description), 'Guideline 1.3: promotional wording in commerce_description');

const pub = ext.publication;
assert(pub && typeof pub.release_notes === 'string' && pub.release_notes.length > 0, 'Missing release_notes');
assert(!PROMO_RE.test(pub.release_notes), 'Guideline 1.3: promotional wording in release_notes');
for (const [locale, tr] of Object.entries(pub.translations || {})) {
  assert(typeof tr.subtitle === 'string' && tr.subtitle.length <= 30 && !tr.subtitle.includes('\n'), `Translation ${locale} subtitle too long (${tr.subtitle?.length})`);
  assert(typeof tr.description === 'string' && tr.description.length <= 4000, `Translation ${locale} description too long`);
  assert(!PROMO_RE.test(tr.subtitle) && !PROMO_RE.test(tr.description), `Guideline 1.3: promotional wording in ${locale} translation`);
}

// Validate mcp.json
assert(mcp.$schema === 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', 'Invalid mcp $schema');
const serverEntries = Object.entries(mcp.mcpServers || {});
assert(serverEntries.length === 1, 'Expected exactly 1 MCP server');
const [serverKey, serverCfg] = serverEntries[0];
assert(serverKey.length > 0, 'Empty server key');
assert(serverCfg.type === 'streamable-http', 'Expected streamable-http transport');
assert(typeof serverCfg.url === 'string' && serverCfg.url.startsWith('https://'), 'Server URL must be HTTPS');
assert(serverCfg.extensions?.['com.openai']?.auth?.type === 'none', 'Expected auth.type === "none"');

// Validate skills
const skillsDir = path.join(PLUGIN_DIR, 'skills');
const skillFolders = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
assert(skillFolders.length >= 1, 'At least one skill directory is required');
for (const dir of skillFolders) {
  assert(!dir.name.startsWith('.'), `Hidden skill directory: ${dir.name}`);
  const mdPath = path.join(skillsDir, dir.name, 'SKILL.md');
  assert(fs.existsSync(mdPath), `Missing SKILL.md in ${dir.name}`);
  const md = readUtf8NoBom(mdPath);
  assert(/^---\r?\n[\s\S]*?\bname:\s*\S+[\s\S]*?\bdescription:\s*\S+[\s\S]*?\r?\n---/.test(md), `Invalid YAML frontmatter in ${mdPath}`);
  assert(!PROMO_RE.test(md), `Guideline 1.3: promotional wording in ${mdPath}`);
}

console.log('OpenAI plugin validation PASSED!');
console.log(`  name: ${plugin.name}@${plugin.version}`);
console.log(`  shortDescription (${iface.shortDescription.length}/30): ${iface.shortDescription}`);
console.log(`  brandColor contrast: light=${lightContrast.toFixed(2)}:1, dark=${darkContrast.toFixed(2)}:1`);
for (const [locale, tr] of Object.entries(pub.translations || {})) {
  console.log(`  translation[${locale}].subtitle (${tr.subtitle.length}/30): ${tr.subtitle}`);
}
console.log(`  positive cases: ${review.test_cases.positive.length}, negative cases: ${review.test_cases.negative.length}`);
console.log(`  skills: ${skillFolders.map((d) => d.name).join(', ')}`);
