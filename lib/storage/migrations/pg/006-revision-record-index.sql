-- #151: the latest protected revision of one record is a proposal's base version. Additive: an index only, no new
-- columns, so earlier rows and pending proposals are untouched. Serves latestRevisionSeq(collection, recordId).
CREATE INDEX revisions_record ON revisions (collection, record_id, seq);
