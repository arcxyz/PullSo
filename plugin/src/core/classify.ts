import type { FileCategory } from './types.ts';

const LOCKFILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'Cargo.lock',
  'go.sum',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'composer.lock',
  'Gemfile.lock',
  'mix.lock',
  'pubspec.lock',
  'Podfile.lock',
  'flake.lock',
  'packages.lock.json',
]);

/** Path rules in the spirit of GitHub Linguist's generated.rb and vendor.yml. */
const GENERATED_PATH_RULES: Array<[RegExp, string]> = [
  [/(^|\/)__snapshots__\//, 'snapshot folder'],
  [/\.snap$/, 'test snapshot'],
  [/(^|\/)(migrations|drizzle)\/meta\/.*_snapshot\.json$/, 'Drizzle snapshot'],
  [/(^|\/)(migrations|drizzle)\/meta\/_journal\.json$/, 'Drizzle journal'],
  [/(^|\/)_meta\/.*\.json$/, 'migration metadata'],
  [/\.min\.(js|css)$/, 'minified file'],
  [/\.(js|css)\.map$/, 'source map'],
  [/(^|\/)dist\//, 'build output folder'],
  [/(^|\/)\.svelte-kit\//, 'SvelteKit output'],
  [/(^|\/)\.next\//, 'Next.js output'],
  [/\.generated\.\w+$/, '.generated file'],
  [/\.gen\.(ts|js|go)$/, '.gen file'],
  [/\.pb\.(go|cc|h)$/, 'protobuf output'],
  [/_pb2(_grpc)?\.pyi?$/, 'protobuf output'],
  [/(^|\/)gen\/.*\.(ts|js|go)$/, 'gen folder'],
  [/(^|\/)(__generated__|generated)([-_][\w-]+)?\//, 'generated folder'],
  [/(^|\/)worker-configuration\.d\.ts$/, 'Wrangler types'],
  [/\.d\.ts\.map$/, 'declaration map'],
];

const VENDORED_PATH_RULES: Array<[RegExp, string]> = [
  [/(^|\/)node_modules\//, 'node_modules'],
  [/(^|\/)vendor\//, 'vendor folder'],
  [/(^|\/)third[_-]party\//, 'third_party folder'],
  [/(^|\/)bower_components\//, 'bower_components'],
];

const GENERATED_MARKERS = [
  /@generated\b/,
  /\bDO NOT EDIT\b/,
  /\bauto-?generated\b/i,
  /\bThis file (was|is) (automatically )?generated\b/i,
  /^\/\/ Code generated .* DO NOT EDIT\.$/m,
];

const BINARY_EXT = /\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|psd|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|war|woff2?|ttf|otf|eot|mp3|mp4|mov|webm|wav|ogg|flac|wasm|so|dylib|dll|exe|bin|dat|db|sqlite)$/i;

const TEST_PATH_RULES: RegExp[] = [
  /(^|\/)(__tests__|__mocks__|tests?|spec|e2e|cypress|playwright|fixtures?)\//i,
  /\.(test|spec|e2e|bench)\.[cm]?[jt]sx?$/i,
  /\.(test|spec)\.(svelte|vue)$/i,
  /_test\.(go|py|rb|exs?)$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /Tests?\.(cs|java|kt|swift)$/,
];

const DOC_PATH_RULES: RegExp[] = [
  /\.(md|mdx|markdown|rst|adoc|txt)$/i,
  /(^|\/)(docs?|adr|adrs|rfcs?)\//i,
  /(^|\/)(LICENSE|CHANGELOG|AUTHORS|CODEOWNERS|NOTICE)(\.\w+)?$/i,
];

const CONFIG_PATH_RULES: RegExp[] = [
  /(^|\/)\.github\//,
  /(^|\/)(Dockerfile|Containerfile|Makefile|Procfile|Justfile)(\.\w+)?$/,
  /(^|\/)docker-compose[\w.-]*\.ya?ml$/,
  /(^|\/)(package|tsconfig[\w.-]*|jsconfig|deno|biome|turbo|nx|lerna|vercel|netlify|renovate)\.json5?$/,
  /(^|\/)(pnpm-workspace|\.?gitlab-ci|\.pre-commit-config|codecov|dependabot)\.ya?ml$/,
  /(^|\/)(wrangler|Cargo|pyproject|netlify|fly)\.toml$/,
  /(^|\/)(vite|vitest|svelte|next|nuxt|astro|eslint|prettier|tailwind|postcss|playwright|jest|drizzle|webpack|rollup|babel|tsup|tsdown)\.config\.[cm]?[jt]s$/,
  /(^|\/)\.(eslintrc|prettierrc|editorconfig|npmrc|nvmrc|node-version|tool-versions|gitattributes|gitignore|dockerignore|env\.example)(\.\w+)?$/,
  /(^|\/)(requirements[\w.-]*\.txt|go\.mod|Gemfile|setup\.cfg|setup\.py)$/,
  /\.(tf|tfvars|hcl)$/,
  /(^|\/)(k8s|helm|charts|deploy|infra|terraform)\//,
];

const LANGUAGES: Array<[RegExp, string]> = [
  [/\.tsx$/, 'tsx'],
  [/\.[cm]?ts$/, 'typescript'],
  [/\.jsx$/, 'jsx'],
  [/\.[cm]?js$/, 'javascript'],
  [/\.svelte$/, 'svelte'],
  [/\.vue$/, 'vue'],
  [/\.astro$/, 'astro'],
  [/\.py$/, 'python'],
  [/\.go$/, 'go'],
  [/\.rs$/, 'rust'],
  [/\.rb$/, 'ruby'],
  [/\.java$/, 'java'],
  [/\.kt$/, 'kotlin'],
  [/\.swift$/, 'swift'],
  [/\.cs$/, 'csharp'],
  [/\.php$/, 'php'],
  [/\.exs?$/, 'elixir'],
  [/\.sql$/, 'sql'],
  [/\.(sh|bash|zsh)$/, 'shell'],
  [/\.css$/, 'css'],
  [/\.s[ac]ss$/, 'scss'],
  [/\.html?$/, 'html'],
  [/\.json5?$/, 'json'],
  [/\.ya?ml$/, 'yaml'],
  [/\.toml$/, 'toml'],
  [/\.mdx?$/, 'markdown'],
];

export function languageOf(path: string): string | undefined {
  for (const [re, lang] of LANGUAGES) if (re.test(path)) return lang;
  return undefined;
}

export function isTestPath(path: string): boolean {
  return TEST_PATH_RULES.some((re) => re.test(path));
}

/** A tiny subset of .gitattributes: the linguist-generated and linguist-vendored attributes. */
export interface AttributeRule {
  pattern: RegExp;
  attribute: 'generated' | 'vendored' | 'documentation';
  value: boolean;
  source: string;
}

function globToRegExp(glob: string): RegExp {
  const anchored = glob.startsWith('/');
  let pattern = anchored ? glob.slice(1) : glob;
  const hasSlash = pattern.includes('/');
  if (pattern.endsWith('/')) pattern += '**';
  let re = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // "**/" matches any number of folders, "**" at the end matches everything.
        if (pattern[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') re += '[^/]';
    else if ('\\^$+.()|{}[]'.includes(ch)) re += `\\${ch}`;
    else re += ch;
  }
  // Patterns without a slash match a file name at any depth, like git does.
  const prefix = anchored || hasSlash ? '^' : '(?:^|/)';
  return new RegExp(`${prefix}${re}(?:/.*)?$`);
}

export function parseGitAttributes(text: string): AttributeRule[] {
  const rules: AttributeRule[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [glob, ...attrs] = line.split(/\s+/);
    if (!glob) continue;
    for (const attr of attrs) {
      const match = /^(-|!)?linguist-(generated|vendored|documentation)(?:=(true|false))?$/.exec(attr);
      if (!match) continue;
      const value = match[1] ? false : match[3] !== 'false';
      rules.push({
        pattern: globToRegExp(glob),
        attribute: match[2] as AttributeRule['attribute'],
        value,
        source: `.gitattributes: ${line}`,
      });
    }
  }
  return rules;
}

export interface Classification {
  category: FileCategory;
  reason?: string;
}

/**
 * Decides how a changed file is shown. `head` is the first lines of the new (or old)
 * contents when known, used to spot "@generated" style markers.
 */
export function classifyFile(
  path: string,
  options: { binary?: boolean; head?: string; attributes?: AttributeRule[] } = {},
): Classification {
  // Later .gitattributes lines win, as in git.
  let attrGenerated: AttributeRule | undefined;
  let attrVendored: AttributeRule | undefined;
  let attrDocs: AttributeRule | undefined;
  for (const rule of options.attributes ?? []) {
    if (!rule.pattern.test(path)) continue;
    if (rule.attribute === 'generated') attrGenerated = rule;
    else if (rule.attribute === 'vendored') attrVendored = rule;
    else attrDocs = rule;
  }

  const name = path.split('/').pop() ?? path;
  if (options.binary || BINARY_EXT.test(path)) return { category: 'binary', reason: 'binary file' };
  if (attrGenerated?.value) return { category: 'generated', reason: attrGenerated.source };
  if (attrVendored?.value) return { category: 'vendored', reason: attrVendored.source };
  if (LOCKFILES.has(name)) return { category: 'lockfile', reason: 'lockfile' };

  if (!attrGenerated) {
    for (const [re, reason] of GENERATED_PATH_RULES) if (re.test(path)) return { category: 'generated', reason };
    const head = options.head?.slice(0, 2000);
    if (head && GENERATED_MARKERS.some((re) => re.test(head))) {
      return { category: 'generated', reason: 'generated-code marker in the file header' };
    }
  }
  if (!attrVendored) {
    for (const [re, reason] of VENDORED_PATH_RULES) if (re.test(path)) return { category: 'vendored', reason };
  }
  if (attrDocs?.value) return { category: 'docs', reason: attrDocs.source };
  if (isTestPath(path)) return { category: 'test' };
  if (DOC_PATH_RULES.some((re) => re.test(path))) return { category: 'docs' };
  if (CONFIG_PATH_RULES.some((re) => re.test(path))) return { category: 'config' };
  return { category: 'code' };
}
