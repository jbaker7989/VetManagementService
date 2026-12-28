set -u
ROOT=$(pwd); W=$(mktemp -d); SRC=$W/source; DATA=$W/data
cp -R test/fixtures/legacy-json $SRC; rm $SRC/README.md; mkdir -p $DATA
export VET_STORAGE=sqlite VET_DATA_DIR=$DATA VET_CLINIC_ID=synthetic-clinic VET_EVAL_API_KEY=''
echo "## base: $(git rev-parse --short HEAD)"
echo "## 1. import killed (SIGKILL) while retaining changes.jsonl"
NODE_OPTIONS="--import=$ROOT/test/helpers/killDuringRetention.mjs" VET_TEST_KILL_RETAINING=changes.jsonl node scripts/migrate-legacy-json.js --source $SRC; echo "exit=$?"
echo "## backups after the kill:"; ls -A $DATA/backups | sed 's/[0-9]\{4\}-.*/<stamp>/'
echo "## 2. the staging directory is aged 2 hours (as an operator finds it later)"
for d in $DATA/backups/.legacy-import-staging-*; do touch -t $(date -v-2H +%Y%m%d%H%M) "$d"; done
echo "## 3. the import runs again"
node scripts/migrate-legacy-json.js --source $SRC; echo "exit=$?"
node scripts/migrate-legacy-json.js --source $SRC --json; echo "exit=$?"
echo "## backups after the re-run:"; ls -A $DATA/backups | sed 's/[0-9]\{4\}-.*/<stamp>/'
rm -rf $W
