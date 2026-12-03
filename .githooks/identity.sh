# Shared by the hooks in this folder and by .github/workflows/identity.yml.
# This repository takes commits and tags from one identity only.
ALLOWED_IDENT='dayinji <8064068+dayinji@users.noreply.github.com>'

identity_failed=0

identity_fail() {
  echo "identity check: $1" >&2
  identity_failed=1
}

# check_ident <what> <"Name <email>">
check_ident() {
  if [ "$2" != "$ALLOWED_IDENT" ]; then
    identity_fail "$1 is '$2', expected '$ALLOWED_IDENT'"
  fi
}

# check_commit <sha>: author and committer
check_commit() {
  short=$(git rev-parse --short "$1")
  check_ident "commit $short author" "$(git log -1 --format='%an <%ae>' "$1")"
  check_ident "commit $short committer" "$(git log -1 --format='%cn <%ce>' "$1")"
}

# check_tag_object <object id>: the tagger of an annotated tag (lightweight tags have none)
check_tag_object() {
  if [ "$(git cat-file -t "$1")" = tag ]; then
    tagger=$(git cat-file tag "$1" | sed -n 's/^tagger \(.* <[^>]*>\) [0-9]* [-+][0-9]*$/\1/p')
    check_ident "tag $(git cat-file tag "$1" | sed -n 's/^tag //p') tagger" "$tagger"
  fi
}

identity_help() {
  cat >&2 <<HELP

This repository only takes commits and tags from:
  $ALLOWED_IDENT
Set it for this checkout:
  git config --local user.name dayinji
  git config --local user.email 8064068+dayinji@users.noreply.github.com
then redo the commit with that identity, e.g.
  git commit --amend --no-edit --reset-author
HELP
}
