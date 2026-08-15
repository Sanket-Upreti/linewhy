#!/usr/bin/env bash
# Builds a throwaway repo whose history has known strata, so you can check the
# descent lands where it should. This is the seed of the eval set: the answer
# is written down, so the tool can be wrong in a way you'll notice.
#
#   ./test/make-fixture.sh /tmp/strata-fixture
#   node src/cli.ts why src/auth/session.js:3 -C /tmp/strata-fixture
#
# Expected: peels the prettier run, then stops at "fix: widen refresh window".
#
# Note what does NOT show up: the merge and the rename. `git log -L` never
# emits them, because neither changed the content of the traced range — git
# does that part of the peeling for us. The classifier's real job is the noise
# that *does* touch content: formatters, comment churn, bulk edits, bots.

set -euo pipefail

DEST="${1:-/tmp/strata-fixture}"
rm -rf "$DEST"
mkdir -p "$DEST"
cd "$DEST"

git init -q -b main
git config user.email fixture@example.com
git config user.name "Fixture Author"
git config commit.gpgsign false

mkdir -p src

# --- layer 4: the original --------------------------------------------------
cat > src/session.js <<'EOF'
export const sessionConfig = {
  cookieName: "sid",
  refreshWindowMs: 30_000,
  sameSite: "lax",
};
EOF
git add -A
git commit -qm "Add session config"

# --- layer 3: BEDROCK, the decision we want the tool to find ----------------
cat > src/session.js <<'EOF'
export const sessionConfig = {
  cookieName: "sid",
  refreshWindowMs: 90_000,
  sameSite: "lax",
};
EOF
git add -A
git commit -qm "fix: widen refresh window to 90s for clock-skewed clients"

# --- layer 2: a merge that carries the line along, explaining nothing -------
git checkout -q -b side
cat > README.md <<'EOF'
# fixture
EOF
git add -A
git commit -qm "Add README"
git checkout -q main
git merge -q --no-ff side -m "Merge branch 'side' into main"

# --- layer 1: a rename, logic untouched -------------------------------------
mkdir -p src/auth
git mv src/session.js src/auth/session.js
git commit -qm "refactor: move session config under src/auth"

# --- layer 0 (HEAD): a formatter run, whitespace only -----------------------
cat > src/auth/session.js <<'EOF'
export const sessionConfig = {
    cookieName: "sid",
    refreshWindowMs: 90_000,
    sameSite: "lax",
};
EOF
git add -A
git commit -qm "chore: run prettier across src/"

echo "fixture at $DEST"
echo "target: src/auth/session.js:3 (refreshWindowMs)"
echo "expected bedrock: fix: widen refresh window to 90s for clock-skewed clients"
