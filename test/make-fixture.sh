#!/usr/bin/env bash
# Builds a throwaway repo whose history has known strata, so the descent can be
# wrong in a way you notice. This is the eval set: every target below has a
# written-down correct answer in test/cases.json.
#
#   ./test/make-fixture.sh /tmp/strata-fixture
#   node test/eval.ts
#
# Four scenarios, chosen so they do not all fail or pass together:
#
#   A  src/auth/session.js:3   a prettier run over a real fix
#   B  src/http/retry.js:3     a plain-language rename over a real fix
#   C  src/util/format.js:2    a bot's bulk reformat over a real fix
#   D  src/api/client.js:2     a whitespace-only reindent over a real fix
#
# B is the one that matters. The rename introduces a line the heuristics have
# never seen before, so `code-changed` fires and they stop there. Nothing in a
# regex can tell "renamed a variable" from "changed what it does" -- that needs
# a reader. It is the case v0.2 exists for.
#
# Note what never appears in any descent: merges and pure file renames.
# `git log -L` omits any commit that did not change the traced content, so git
# does that part of the peeling before the classifier is ever asked.

set -euo pipefail

DEST="${1:-/tmp/strata-fixture}"
rm -rf "$DEST"
mkdir -p "$DEST"
cd "$DEST"

git init -q -b main
git config user.email fixture@example.com
git config user.name "Fixture Author"
git config commit.gpgsign false

commit() { git add -A; git commit -q -m "$1"; }

# --- A: prettier over a real fix -------------------------------------------
mkdir -p src
cat > src/session.js <<'EOF'
export const sessionConfig = {
  cookieName: "sid",
  refreshWindowMs: 30_000,
  sameSite: "lax",
};
EOF
commit "Add session config"

sed -i 's/30_000/90_000/' src/session.js
commit "fix: widen refresh window to 90s for clock-skewed clients"

# A merge and a rename, neither of which should ever reach the classifier.
git checkout -q -b side
echo "# fixture" > README.md
commit "Add README"
git checkout -q main
git merge -q --no-ff side -m "Merge branch 'side' into main"

mkdir -p src/auth
git mv src/session.js src/auth/session.js
commit "refactor: move session config under src/auth"

cat > src/auth/session.js <<'EOF'
export const sessionConfig = {
    cookieName: "sid",
    refreshWindowMs: 90_000,
    sameSite: "lax",
};
EOF
commit "chore: run prettier across src/"

# --- B: a rename in plain language, on top of a real fix -------------------
mkdir -p src/http
cat > src/http/retry.js <<'EOF'
// Backoff for flaky upstreams.
export function retryDelay(attempt, baseMs = 200) {
  const delay = baseMs * attempt;
  return Math.min(delay, 10_000);
}
EOF
commit "Add a retry delay helper"

cat > src/http/retry.js <<'EOF'
// Backoff for flaky upstreams.
export function retryDelay(attempt, baseMs = 200) {
  const delay = baseMs * 2 ** attempt;
  return Math.min(delay, 10_000);
}
EOF
commit "fix: back off exponentially instead of linearly"

cat > src/http/retry.js <<'EOF'
// Backoff for flaky upstreams.
export function retryDelay(attempt, baseDelayMs = 200) {
  const delay = baseDelayMs * 2 ** attempt;
  return Math.min(delay, 10_000);
}
EOF
# Deliberately does not contain the word "rename": the heuristics have a regex
# for that word, and a case they win on a keyword proves nothing.
commit "Give the base delay a clearer name"

# --- C: a bot's bulk reformat over a real fix ------------------------------
mkdir -p src/util
cat > src/util/format.js <<'EOF'
export function padMinutes(value) {
  return String(value);
}
EOF
commit "Add a minute formatter"

cat > src/util/format.js <<'EOF'
export function padMinutes(value) {
  return String(value).padStart(2, "0");
}
EOF
commit "fix: pad single-digit minutes so timestamps line up"

cat > src/util/format.js <<'EOF'
export function padMinutes(value) {
    return String(value).padStart(2, "0");
}
EOF
git add -A
git -c user.name="dependabot[bot]" -c user.email="49699333+dependabot[bot]@users.noreply.github.com" \
  commit -q -m "style: apply the new formatter config repo-wide"

# --- D: a whitespace-only reindent over a real fix --------------------------
mkdir -p src/api
cat > src/api/client.js <<'EOF'
export const clientOptions = {
    timeoutMs: 5_000,
    retries: 3,
};
EOF
commit "Add shared client options"

sed -i 's/5_000/15_000/' src/api/client.js
commit "Bump the request timeout to 15s so slow mirrors finish"

cat > src/api/client.js <<'EOF'
export const clientOptions = {
  timeoutMs: 15_000,
  retries: 3,
};
EOF
commit "chore: reindent to two spaces"

echo "fixture at $DEST"
echo
echo "targets:"
grep -n 'refreshWindowMs' src/auth/session.js | sed 's/^/  src\/auth\/session.js:/'
grep -n 'const delay'     src/http/retry.js   | sed 's/^/  src\/http\/retry.js:/'
grep -n 'padStart'        src/util/format.js  | sed 's/^/  src\/util\/format.js:/'
grep -n 'timeoutMs'       src/api/client.js   | sed 's/^/  src\/api\/client.js:/'
