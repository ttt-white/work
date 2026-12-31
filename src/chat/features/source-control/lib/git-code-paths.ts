/** Conservative path-only heuristic separating regenerated churn from authored branch totals; false positives understate work.
 * Use anchored raw-path regexes as in test-code-path.ts. */

// Exclude build/target/out/bin: they commonly contain authored source.
const GENERATED_DIRECTORY =
  /(?:^|[/\\])(?:__generated__|__pycache__|\.next|\.nuxt|coverage|dist|generated|node_modules|vendor)[/\\]/i;

// Lockfiles regenerate wholesale. Two narrow anchored regexes reject nonmatches faster than one wide alternation (12.5k-path measurement).
const LOCKFILE =
  /(?:^|[/\\])(?:bun\.lockb?|cargo\.lock|composer\.lock|flake\.lock|gemfile\.lock|go\.sum|gradle\.lockfile|mix\.lock|npm-shrinkwrap\.json|package-lock\.json|packages\.lock\.json|pipfile\.lock|pnpm-lock\.yaml|poetry\.lock|pubspec\.lock|uv\.lock|yarn\.lock)$/i;

const GENERATED_BASENAME = new RegExp(
  `(?:${[
    /\.(?:generated|designer)\.[^./\\]+/, // Foo.generated.ts, Form.Designer.cs
    // Allow plugin suffix segments such as service.pb.gw.go and service.pb.validate.go.
    /[._](?:pb|pb2|pb2_grpc)\.(?:[^./\\]+\.)*[^./\\]+/,
    /[._]gen\.[^./\\]+/, // schema.gen.ts, mock_gen.go
    /_generated\.[^./\\]+/, // bindings_generated.go
    /\.(?:g|freezed)\.dart/, // model.g.dart
    /\.min\.(?:js|css|mjs)/,
    /\.(?:js|css|mjs)\.map/, // source maps
    /\.snap/, // vitest/jest snapshots, rewritten by `-u`
  ]
    .map((pattern) => pattern.source)
    .join('|')})$`,
  'i',
);

/** Accepts POSIX and Windows separators — git reports `/`, callers may not. */
export function isGeneratedCodePath(filePath: string): boolean {
  return GENERATED_BASENAME.test(filePath) || LOCKFILE.test(filePath) || GENERATED_DIRECTORY.test(filePath);
}
// Conservative path-only test classification for branch line totals; avoid per-file normalization.

// Match directory segments, not filenames. Keep specs/ excluded (usually production specifications); test basenames still match there.
const TEST_DIRECTORY = /(?:^|[/\\])(?:__mocks__|__snapshots__|__tests__|cypress|e2e|spec|tests?|testdata)[/\\]/i;

// Keep matches inside basenames; combine ecosystem patterns so V8 scans each path once.
const TEST_BASENAME = new RegExp(
  `(?:${[
    /\.(?:test|spec)\.[^./\\]+/, // Chip.test.tsx, git-status.spec.js
    /[-_](?:test|spec)s?\.[^./\\]+/, // handler_test.go, user_spec.rb
    // Restrict test_ to Python or fixtures/pages become tests. test_client.py remains indistinguishable from a pytest module.
    /(?:^|[/\\])test_[^./\\]*\.py/,
    /(?:^|[/\\])conftest\.py/,
    /(?:^|[/\\])tests\.py/, // Django and unittest test modules (polls/tests.py)
    /\.snap/,
  ]
    .map((pattern) => pattern.source)
    .join('|')})$`,
  'i',
);

// Use case-sensitive conventional Test/Tests/Spec suffixes or Contest.java/Latest.kt become false positives.
const TEST_TYPE_NAME_SUFFIX = /(?:Test|Tests|Spec)\.(?:java|kt|kts|scala|groovy|cs|swift|php|rb)$/;

/** Accepts POSIX and Windows separators — git reports `/`, callers may not. */
export function isTestCodePath(filePath: string): boolean {
  return TEST_DIRECTORY.test(filePath) || TEST_BASENAME.test(filePath) || TEST_TYPE_NAME_SUFFIX.test(filePath);
}
