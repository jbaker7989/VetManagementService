# #295 reproduction: run from the repository root with `sh specs/295-retention-rename-cleanup/evidence/repro.sh`.
# Synthetic fixture (test/fixtures/legacy-json), throwaway SQLite destination, no keys.
set -u
ROOT=$(pwd); W=$(mktemp -d); SRC=$W/source; DATA=$W/data
cp -R test/fixtures/legacy-json $SRC; rm $SRC/README.md; mkdir -p $DATA
export VET_STORAGE=sqlite VET_DATA_DIR=$DATA VET_CLINIC_ID=synthetic-clinic VET_EVAL_API_KEY=''
FAULT="--import=$ROOT/test/helpers/failDirectorySync.mjs"
names() { ls -A $DATA/backups | sed 's/[0-9]\{4\}-[0-9TZ.-]*/<stamp>/'; }
history() { node --input-type=module -e "import { discoverRetainedHistorySources } from '$ROOT/lib/storage/legacyImport.js'; console.log((await discoverRetainedHistorySources(process.argv[1])).filter(({ kind }) => kind === 'retained_change_log').length + ' retained change log(s) discovered')" $DATA/backups; }
echo "## base: $(git rev-parse --short HEAD)"
echo "## 1. import with EIO on the backup directory's fsync after the rename"
NODE_OPTIONS="$FAULT" VET_TEST_FAIL_DIRSYNC=backup node scripts/migrate-legacy-json.js --source $SRC; echo "exit=$?"
echo "## backups after the failed import:"; names; history
echo "## 2. the same fault again (a retry on the same host)"
NODE_OPTIONS="$FAULT" VET_TEST_FAIL_DIRSYNC=backup node scripts/migrate-legacy-json.js --source $SRC; echo "exit=$?"
echo "## backups after the retry:"; names; history
echo "## 3. a retry without the fault"
node scripts/migrate-legacy-json.js --source $SRC; echo "exit=$?"
echo "## backups after the clean retry:"; names; history
rm -rf $W
