# rStats.js 1.49.3 beside this folder: its licences and the fixtures of the tests
set -euo pipefail
# (Git Bash would turn /LICENSE into a path of Windows)
export MSYS_NO_PATHCONV=1
git clone --quiet --depth 1 --branch v1.49.3 --filter=blob:none --no-checkout https://github.com/numero-uno-jpn/rStats.js ../rStats.js
cd ../rStats.js
git sparse-checkout set --no-cone /LICENSE /THIRD_PARTY_NOTICES.md '/test/fixtures/*.json'
git checkout --quiet
