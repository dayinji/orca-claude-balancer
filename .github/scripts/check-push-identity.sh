#!/bin/sh
# Fails a push to this repository that brings in a commit or tag from any identity
# other than the one in .githooks/identity.sh.
# Usage: check-push-identity.sh <ref> <before> <after>  (from the push event)
# Commits that arrived through a merged pull request from a fork are exempt,
# so outside contributions can be merged; they are looked up with `gh`.
set -eu
. "$(dirname "$0")/../../.githooks/identity.sh"

ref="$1" before="$2" after="$3"
zero=$(echo "$after" | tr '0-9a-f' '0')
[ "$after" = "$zero" ] && { echo "ref deleted, nothing to check"; exit 0; }

# What this push brings in: past the old value of the ref and past every other
# branch and tag, all of which were checked when they were pushed.
pushed=$(git rev-parse -q --verify "$ref" 2>/dev/null || echo "$after")
exclude=$(git for-each-ref --format='%(objectname)' refs/remotes/origin refs/tags |
  { grep -v -e "^$pushed\$" -e "^$after\$" || true; } | sed 's/^/^/')
if [ "$before" != "$zero" ] && git cat-file -e "$before^{commit}" 2>/dev/null; then
  exclude="$exclude ^$before"
fi

case "$ref" in
  refs/tags/*) check_tag_object "$pushed" ;;
esac

from_fork_pr() {
  [ -n "${GITHUB_REPOSITORY:-}" ] || return 1
  n=$(gh api "repos/$GITHUB_REPOSITORY/commits/$1/pulls" \
    --jq "[.[] | select(.merged_at != null and .head.repo.full_name != \"$GITHUB_REPOSITORY\")] | length" 2>/dev/null || echo 0)
  [ "$n" -gt 0 ]
}

count=0
for c in $(git rev-list "$after^{commit}" $exclude); do
  count=$((count + 1))
  before_failed=$identity_failed
  check_commit "$c"
  if [ "$identity_failed" -ne "$before_failed" ] && from_fork_pr "$c"; then
    echo "  (commit $c came in through a merged pull request from a fork: allowed)" >&2
    identity_failed=$before_failed
  fi
done
echo "checked $count new commit(s) on $ref"

if [ "$identity_failed" -ne 0 ]; then
  identity_help
  exit 1
fi
echo "all identities are $ALLOWED_IDENT"
