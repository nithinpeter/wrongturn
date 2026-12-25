#!/usr/bin/env bash
# Gets one of the projects at the commit it was tried on, adds its evals and runs them.
#   trials/run.sh <name> [directory]
# Install scripts stay off, and the model is scripted, so no key is needed.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
name=${1:-}
runner=(npx --no-install)
case "$name" in
  openai-airline) repo=openai/openai-agents-js commit=61d98448a633532b1f3b70665a189895bec49e0c path=examples/customer-service eval=airline ;;
  langchain-email) repo=langchain-ai/agents-from-scratch-ts commit=57739db9b7837e0726d01ac09fdf8f612e03f9cb path=. eval=hitl-email ;;
  anthropic-support) repo=anthropics/claude-quickstarts commit=9089c6a3c9cee90dcc882aacad5a7b79589d890d path=customer-support-agent eval=support-chat ;;
  dexter) repo=virattt/dexter commit=534f6be455523c5926eba72bdaf4f914555be5c9 path=. eval=dexter runner=(bunx --bun) ;;
  mastra-sql) repo=mastra-ai/template-text-to-sql commit=d813a4ba8376a864e713a96416b5006c0dad8c03 path=. eval=sql-agent ;;
  anthropic-email) repo=anthropics/claude-agent-sdk-demos commit=826b268506a5f3707623c9e6140b200befcbebae path=email-agent eval=email-chat runner=(bunx --bun) ;;
  *) echo "Usage: trials/run.sh <name> [directory], where <name> is one of:" >&2
     find "$here" -mindepth 1 -maxdepth 1 -type d -printf '  %f\n' | sort >&2
     exit 2 ;;
esac

checkout=${2:-$(mktemp -d)/$name}
mkdir -p "$checkout"
cd "$checkout"
git init -q
git fetch -q --depth 1 "https://github.com/$repo" "$commit"
git checkout -q FETCH_HEAD

# Out of its own repository, so that the rest of a monorepo is not needed.
project=$checkout/.trial
mkdir "$project"
git archive HEAD "$path" | tar -x -C "$project"
cd "$project/$path"
git init -q
git apply "$here/$name/changes.patch"
cp -r "$here/$name/evals" .

npm install --ignore-scripts --no-audit --no-fund --loglevel=error
npm install --save-dev --ignore-scripts --no-audit --no-fund --loglevel=error wrongturn@0.2.0
echo "Project: $PWD"
exec "${runner[@]}" wrongturn run "$eval" --model scripted --gate
